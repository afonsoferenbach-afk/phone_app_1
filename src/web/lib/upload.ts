import type { Attachment } from '../../shared/types.ts';
import { ApiError } from './api.ts';

/** Gets files ready and sends them to the server. */

const MAX_SIDE = 2000;
const MAX_PICTURE_BYTES = 3.5 * 1024 * 1024;
export const MAX_FILE_BYTES = 30 * 1024 * 1024;

export interface Prepared {
  data: Blob;
  name: string;
  width: number | null;
  height: number | null;
}

export const isPicture = (file: File): boolean =>
  file.type.startsWith('image/') || /\.(?:jpe?g|png|gif|webp|heic|heif|avif|bmp)$/i.test(file.name);

async function openPicture(file: Blob): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

function draw(image: HTMLImageElement, side: number, background: string | null): HTMLCanvasElement {
  const scale = Math.min(1, side / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext('2d')!;
  if (background) {
    context.fillStyle = background;
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/**
 * Photos are made smaller, turned the right way up and saved again. That also removes hidden details
 * such as the place where a photo was taken, before anything is sent to an AI service.
 */
async function preparePicture(file: File): Promise<Prepared> {
  let image: HTMLImageElement;
  try {
    image = await openPicture(file);
  } catch {
    throw new ApiError(415, `This browser can’t open “${file.name}”. Save it as a JPEG or PNG and try again.`);
  }
  const { naturalWidth: width, naturalHeight: height } = image;
  if (!width || !height) throw new ApiError(415, `“${file.name}” has no size, so it can’t be sent as a picture.`);
  const fits = Math.max(width, height) <= MAX_SIDE && file.size <= MAX_PICTURE_BYTES;
  const base = file.name.replace(/\.[^.]*$/, '') || 'Photo';

  if (fits && ['image/png', 'image/webp', 'image/gif'].includes(file.type)) {
    return { data: file, name: file.name, width, height };
  }
  if (file.type === 'image/png' || file.type === 'image/webp') {
    // Screenshots keep their sharp edges, unless that makes them too heavy.
    const canvas = draw(image, MAX_SIDE, null);
    const png = await toBlob(canvas, 'image/png');
    if (png && png.size <= MAX_PICTURE_BYTES) {
      return { data: png, name: `${base}.png`, width: canvas.width, height: canvas.height };
    }
  }
  for (const [side, quality] of [[MAX_SIDE, 0.86], [1600, 0.75]] as const) {
    const canvas = draw(image, side, '#ffffff');
    const jpeg = await toBlob(canvas, 'image/jpeg', quality);
    if (jpeg && (jpeg.size <= MAX_PICTURE_BYTES || side === 1600)) {
      return { data: jpeg, name: `${base}.jpg`, width: canvas.width, height: canvas.height };
    }
  }
  throw new ApiError(415, `“${file.name}” couldn’t be prepared for sending.`);
}

export async function prepareFile(file: File): Promise<Prepared> {
  if (isPicture(file)) return preparePicture(file);
  if (file.size > MAX_FILE_BYTES) throw new ApiError(413, `“${file.name}” is too big. The limit is 30 MB.`);
  if (!file.size) throw new ApiError(400, `“${file.name}” is empty.`);
  return { data: file, name: file.name, width: null, height: null };
}

/** Uses the older kind of request, because only that one can tell how far an upload is. */
export function upload(prepared: Prepared, onProgress: (part: number) => void, signal?: AbortSignal): Promise<Attachment> {
  return new Promise((resolve, reject) => {
    const query = new URLSearchParams({ name: prepared.name });
    if (prepared.width && prepared.height) {
      query.set('width', String(prepared.width));
      query.set('height', String(prepared.height));
    }
    const request = new XMLHttpRequest();
    request.open('POST', `/api/files?${query}`);
    request.setRequestHeader('content-type', 'application/octet-stream');
    request.upload.onprogress = (event) => event.lengthComputable && onProgress(event.loaded / event.total);
    request.onload = () => {
      let body: (Attachment & { error?: string }) | null = null;
      try {
        body = JSON.parse(request.responseText) as Attachment & { error?: string };
      } catch {
        // Reported below.
      }
      if (request.status === 200 && body) resolve(body);
      else reject(new ApiError(request.status, body?.error ?? 'The file couldn’t be uploaded.'));
    };
    request.onerror = () => reject(new ApiError(0, 'The file couldn’t be uploaded. Check your connection.'));
    request.onabort = () => reject(new ApiError(0, 'Cancelled.'));
    signal?.addEventListener('abort', () => request.abort());
    request.send(prepared.data);
  });
}

/** A small square picture for an avatar. */
export async function uploadAvatar(file: File): Promise<Attachment> {
  let image: HTMLImageElement;
  try {
    image = await openPicture(file);
  } catch {
    throw new ApiError(415, 'This browser can’t open that picture. Try a JPEG or PNG.');
  }
  const size = 320;
  const side = Math.min(image.naturalWidth, image.naturalHeight);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const context = canvas.getContext('2d')!;
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, size, size);
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, 0, 0, size, size);
  const data = await toBlob(canvas, 'image/jpeg', 0.88);
  if (!data) throw new ApiError(415, 'That picture couldn’t be prepared.');
  return upload({ data, name: 'avatar.jpg', width: size, height: size }, () => {});
}
