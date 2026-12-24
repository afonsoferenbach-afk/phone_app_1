import { writeFile } from 'node:fs/promises';
import { inflateRawSync } from 'node:zlib';
import type { Attachment } from '../shared/types.ts';
import { newId } from './crypto.ts';
import { UserError } from './errors.ts';
import type { Store } from './store.ts';

export const MAX_UPLOAD = 30 * 1024 * 1024;
const MAX_TEXT = 4 * 1024 * 1024;

export interface UploadInput {
  name: string;
  data: Buffer;
  width: number | null;
  height: number | null;
}

/** Recognises a file by its contents. Names and types sent by a browser can't be trusted. */
function sniff(data: Buffer): { kind: 'image' | 'pdf'; mime: string } | null {
  const ascii = data.subarray(0, 16).toString('latin1');
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return { kind: 'image', mime: 'image/jpeg' };
  if (ascii.startsWith('\x89PNG\r\n\x1a\n')) return { kind: 'image', mime: 'image/png' };
  if (ascii.startsWith('GIF87a') || ascii.startsWith('GIF89a')) return { kind: 'image', mime: 'image/gif' };
  if (ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP') return { kind: 'image', mime: 'image/webp' };
  if (data.subarray(0, 1024).includes('%PDF-')) return { kind: 'pdf', mime: 'application/pdf' };
  return null;
}

function decodeText(data: Buffer): string | null {
  const encoding =
    data[0] === 0xff && data[1] === 0xfe ? 'utf-16le' : data[0] === 0xfe && data[1] === 0xff ? 'utf-16be' : 'utf-8';
  try {
    const text = new TextDecoder(encoding, { fatal: true }).decode(data);
    return text.includes('\0') ? null : text;
  } catch {
    // Older Windows programs still write text this way. Real binary files are full of control characters.
    const text = new TextDecoder('windows-1252').decode(data);
    // eslint-disable-next-line no-control-regex
    return /[\x00-\x08\x0e-\x1f]/.test(text) ? null : text;
  }
}

export async function saveUpload(store: Store, input: UploadInput): Promise<Attachment> {
  const { data } = input;
  if (!data.length) throw new UserError(400, 'That file is empty.');
  const name = cleanName(input.name);
  const known = sniff(data);
  const file: Attachment = {
    id: newId(),
    kind: known?.kind ?? 'text',
    name,
    mime: known?.mime ?? 'text/plain',
    size: data.length,
    width: known?.kind === 'image' ? input.width : null,
    height: known?.kind === 'image' ? input.height : null,
    pages: null,
  };
  let content: string | null = null;
  if (file.kind === 'pdf') {
    file.pages = await countPages(data);
  } else if (file.kind === 'text') {
    content = readWordText(data) ?? decodeText(data);
    if (content === null) {
      throw new UserError(415, `“${name}” can’t be sent. Pictures, PDFs, Word documents and text files work.`);
    }
    if (content.length > MAX_TEXT) throw new UserError(413, `“${name}” is too long to read.`);
  }
  await writeFile(store.filePath(file.id), data, { mode: 0o600 });
  store.insertFile(file, content);
  return file;
}

function cleanName(name: string): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = name.replace(/^.*[\\/]/, '').replace(/[\x00-\x1f\x7f]/g, '').trim();
  return cleaned.slice(-120) || 'file';
}

async function openPdf(data: Uint8Array) {
  const { getDocumentProxy } = await import('unpdf');
  // The reader takes over the memory it is given, so it gets its own copy.
  return getDocumentProxy(new Uint8Array(data), { verbosity: 0 });
}

async function countPages(data: Buffer): Promise<number | null> {
  try {
    const pdf = await openPdf(data);
    const pages = pdf.numPages;
    await pdf.loadingTask.destroy();
    return pages;
  } catch (error) {
    if (error instanceof Error && error.name === 'PasswordException') {
      throw new UserError(415, 'This PDF is protected with a password. Remove the password and send it again.');
    }
    // Some models read PDFs that this reader can't.
    return null;
  }
}

/** The words in a PDF, one page after the other. Empty when it only holds scans. */
export async function readPdfText(data: Buffer): Promise<string> {
  try {
    const pdf = await openPdf(data);
    try {
      const { extractText } = await import('unpdf');
      const { text } = await extractText(pdf, { mergePages: false });
      const filled = text.filter((page) => page.trim());
      return filled.length > 1 ? text.map((page, i) => `[Page ${i + 1}]\n${page.trim()}`).join('\n\n') : (filled[0] ?? '');
    } finally {
      await pdf.loadingTask.destroy();
    }
  } catch {
    return '';
  }
}

/** Word documents are zip files with the text in one XML file inside. */
function readWordText(data: Buffer): string | null {
  if (data.length < 4 || data.readUInt32LE(0) !== 0x04034b50) return null;
  const xml = readZipEntry(data, 'word/document.xml');
  if (!xml) return null;
  return xml
    .toString('utf8')
    .replace(/<w:(?:tab|ptab)\b[^>]*\/?>/g, '\t')
    .replace(/<w:(?:br|cr)\b[^>]*\/?>/g, '\n')
    .replace(/<\/w:tc>/g, '\t')
    .replace(/<\/w:(?:p|tr)>/g, '\n')
    .replace(/<w:(?:instrText|delText)\b[^>]*>[^<]*<\/w:(?:instrText|delText)>/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(?:x([0-9a-f]+)|(\d+));/gi, (_, hex?: string, decimal?: string) =>
      String.fromCodePoint(Math.min(hex ? parseInt(hex, 16) : Number(decimal), 0x10ffff)),
    )
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function readZipEntry(zip: Buffer, wanted: string): Buffer | null {
  try {
    // The table of contents is at the end, behind a marker.
    const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (end === -1) return null;
    const count = zip.readUInt16LE(end + 10);
    let at = zip.readUInt32LE(end + 16);
    for (let i = 0; i < count; i++) {
      if (zip.readUInt32LE(at) !== 0x02014b50) return null;
      const method = zip.readUInt16LE(at + 10);
      const packedSize = zip.readUInt32LE(at + 20);
      const nameLength = zip.readUInt16LE(at + 28);
      const skip = zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
      const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
      if (name === wanted) {
        const local = zip.readUInt32LE(at + 42);
        const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
        const packed = zip.subarray(start, start + packedSize);
        if (method === 0) return packed;
        return method === 8 ? inflateRawSync(packed, { maxOutputLength: 64 * 1024 * 1024 }) : null;
      }
      at += 46 + nameLength + skip;
    }
  } catch {
    // Not a zip file after all, or a damaged one.
  }
  return null;
}
