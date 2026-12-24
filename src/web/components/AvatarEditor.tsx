import { ImagePlus, Smile, Type } from 'lucide-react';
import { useRef, useState } from 'react';
import { AVATAR_COLORS, initials } from '../../shared/text.ts';
import type { Avatar as AvatarData } from '../../shared/types.ts';
import { errorText } from '../lib/api.ts';
import { toast } from '../lib/overlays.ts';
import { uploadAvatar } from '../lib/upload.ts';
import { EmojiGrid } from './EmojiGrid.tsx';
import { Avatar, Spinner } from './ui.tsx';

/** A picture, an emoji or letters, on one of twelve colours. */
export function AvatarEditor({ value, name, onChange }: { value: AvatarData; name: string; onChange: (avatar: AvatarData) => void }) {
  const [open, setOpen] = useState<'emoji' | null>(null);
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);

  const pick = async (picture: File): Promise<void> => {
    setBusy(true);
    try {
      onChange({ ...value, fileId: (await uploadAvatar(picture)).id });
    } catch (error) {
      toast(errorText(error));
    }
    setBusy(false);
  };

  return (
    <div className="avatar-editor">
      <button type="button" className="avatar-big" onClick={() => file.current?.click()}>
        <span className="sr-only">Choose a picture</span>
        <Avatar avatar={value.text || value.fileId ? value : { ...value, text: initials(name) }} size={112} />
        {busy && (
          <span className="avatar-busy">
            <Spinner />
          </span>
        )}
      </button>
      <div className="avatar-tools">
        <button type="button" onClick={() => file.current?.click()}>
          <ImagePlus size={18} aria-hidden /> Picture
        </button>
        <button type="button" aria-expanded={open === 'emoji'} onClick={() => setOpen(open ? null : 'emoji')}>
          <Smile size={18} aria-hidden /> Emoji
        </button>
        <button
          type="button"
          onClick={() => {
            setOpen(null);
            onChange({ ...value, text: initials(name), fileId: null });
          }}
        >
          <Type size={18} aria-hidden /> Letters
        </button>
      </div>
      {open === 'emoji' && (
        <EmojiGrid
          onPick={(emoji) => {
            onChange({ ...value, text: emoji, fileId: null });
            setOpen(null);
          }}
        />
      )}
      {!value.fileId && (
        <div className="swatches" role="radiogroup" aria-label="Colour">
          {Array.from({ length: AVATAR_COLORS }, (_, color) => (
            <button
              key={color}
              type="button"
              role="radio"
              aria-checked={value.color === color}
              aria-label={`Colour ${color + 1}`}
              data-color={color}
              onClick={() => onChange({ ...value, color })}
            />
          ))}
        </div>
      )}
      <input
        ref={file}
        type="file"
        accept="image/*"
        hidden
        onChange={(event) => {
          const picture = event.target.files?.[0];
          event.target.value = '';
          if (picture) void pick(picture);
        }}
      />
    </div>
  );
}
