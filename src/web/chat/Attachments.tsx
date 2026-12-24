import { Download, FileText, FileType, Image, type LucideIcon } from 'lucide-react';
import { formatBytes } from '../../shared/text.ts';
import type { Attachment } from '../../shared/types.ts';
import { IconButton } from '../components/ui.tsx';
import { isIos, isStandalone } from '../lib/device.ts';
import { plural } from '../lib/format.ts';
import { closeDialog, openDialog, toast } from '../lib/overlays.ts';
import { Modal } from '../components/Overlays.tsx';

export const KIND_ICONS: Record<Attachment['kind'], LucideIcon> = { image: Image, pdf: FileType, text: FileText };

export const fileUrl = (file: Pick<Attachment, 'id'>, download = false): string => `/api/files/${file.id}${download ? '?download=1' : ''}`;

export function fileFacts(file: Attachment): string {
  const kind = file.name.includes('.') ? file.name.split('.').pop()!.toUpperCase().slice(0, 6) : file.kind === 'pdf' ? 'PDF' : 'File';
  return [file.pages ? plural(file.pages, 'page') : null, formatBytes(file.size), kind].filter(Boolean).join(' · ');
}

/**
 * Saves or shows a file. An app on the Home Screen of an iPhone has no "back" button for files,
 * so there the share sheet is used instead.
 */
export async function openFile(file: Attachment): Promise<void> {
  if (isIos && isStandalone()) {
    try {
      const response = await fetch(fileUrl(file));
      const shared = new File([await response.blob()], file.name, { type: file.kind === 'text' ? 'text/plain' : file.mime });
      if (navigator.canShare?.({ files: [shared] })) return await navigator.share({ files: [shared] });
    } catch (error) {
      if ((error as Error).name === 'AbortError') return;
    }
    toast('To open files, visit this app in Safari.');
    return;
  }
  const link = document.createElement('a');
  link.href = fileUrl(file, file.kind !== 'pdf');
  link.rel = 'noopener';
  if (file.kind === 'pdf') link.target = '_blank';
  else link.download = file.name;
  link.click();
}

export function Attachments({ files }: { files: Attachment[] }) {
  const pictures = files.filter((file) => file.kind === 'image');
  const others = files.filter((file) => file.kind !== 'image');
  return (
    <div className={others.length ? 'attachments' : 'attachments only-pictures'}>
      {pictures.length > 0 && (
        <div className={pictures.length === 1 ? 'pictures single' : 'pictures'}>
          {pictures.map((file) => (
            <button
              key={file.id}
              type="button"
              className="picture"
              style={pictures.length === 1 && file.width && file.height ? { aspectRatio: `${file.width} / ${file.height}` } : undefined}
              onClick={() => openDialog(<Viewer file={file} />)}
              aria-label={`Open ${file.name}`}
            >
              <img src={fileUrl(file)} alt={file.name} loading="lazy" draggable={false} />
            </button>
          ))}
        </div>
      )}
      {others.map((file) => {
        const Icon = KIND_ICONS[file.kind];
        return (
          <button key={file.id} type="button" className="file" onClick={() => void openFile(file)}>
            <Icon size={28} strokeWidth={1.5} aria-hidden className={`file-icon ${file.kind}`} />
            <span className="file-main">
              <span className="file-name">{file.name}</span>
              <span className="file-facts">{fileFacts(file)}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

function Viewer({ file }: { file: Attachment }) {
  return (
    <Modal label={file.name} className="viewer" onClose={closeDialog}>
      <div className="viewer-head">
        <span>{file.name}</span>
        <IconButton icon={Download} label="Save picture" onClick={() => void openFile(file)} />
        <button type="button" className="viewer-close" onClick={closeDialog} data-first>
          Close
        </button>
      </div>
      <div className="viewer-body" onClick={(event) => event.target === event.currentTarget && closeDialog()}>
        <img src={fileUrl(file)} alt={file.name} />
      </div>
    </Modal>
  );
}
