import { FileText, Image, type LucideIcon, Pencil, Plus, Reply, SendHorizontal, Smile, Square, X } from 'lucide-react';
import {
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { foldText } from '../../shared/text.ts';
import type { Attachment, Bot, Chat, Quote } from '../../shared/types.ts';
import { EmojiGrid } from '../components/EmojiGrid.tsx';
import { Avatar, IconButton, Spinner } from '../components/ui.tsx';
import { sendMessage, stopChat } from '../lib/actions.ts';
import { errorText } from '../lib/api.ts';
import { isTouch, randomId, TOUCH, useMedia } from '../lib/device.ts';
import { openMenu, toast } from '../lib/overlays.ts';
import { usePreferences } from '../lib/preferences.ts';
import { setDraft, useApp } from '../lib/state.ts';
import { isPicture, prepareFile, upload } from '../lib/upload.ts';
import { fileFacts, fileUrl, KIND_ICONS } from './Attachments.tsx';
import { QuoteBox } from './Bubble.tsx';

const MAX_FILES = 10;
/** What the server can read. The list is only a hint for the file window: every file is checked after choosing. */
const DOCUMENTS = '.pdf,.docx,.txt,.md,.csv,.tsv,.json,.xml,.html,.css,.js,.ts,.tsx,.jsx,.py,.java,.c,.cpp,.h,.cs,.go,.rs,.rb,.php,.swift,.kt,.sql,.sh,.yaml,.yml,.toml,.ini,.log,text/*,application/pdf';

/** A file above the text box, from the moment it's chosen. */
interface Tray {
  key: string;
  name: string;
  preview: string | null;
  progress: number;
  file: Attachment | null;
  /** The file once the server has it, or null when that didn't work. */
  done: Promise<Attachment | null>;
  cancel: AbortController;
}

/** Finishes a message whose chat was left while its files were still on their way. */
async function sendWhenReady(chatId: string, text: string, tray: Tray[], quote: Quote | null): Promise<void> {
  const files = (await Promise.all(tray.map((item) => item.done))).filter((file) => file !== null);
  for (const item of tray) if (item.preview) URL.revokeObjectURL(item.preview);
  if (files.length === tray.length) sendMessage(chatId, { text: text.trim(), attachments: files, quote });
  // The reason was already shown.
  else setDraft(chatId, text);
}

export interface Editing {
  messageId: string;
  text: string;
}

export interface ComposerHandle {
  focus: () => void;
  addFiles: (files: File[]) => void;
}

interface Props {
  ref: Ref<ComposerHandle>;
  chat: Chat;
  bots: Bot[];
  busy: boolean;
  quote: Quote | null;
  onQuote: (quote: Quote | null) => void;
  editing: Editing | null;
  onEditing: (editing: Editing | null) => void;
  onSaveEdit: (messageId: string, text: string) => Promise<boolean>;
  /** Pressing the up arrow in an empty box changes your last message. */
  onEditLast: () => void;
  onSent: () => void;
}

export function Composer({ ref, chat, bots, busy, quote, onQuote, editing, onEditing, onSaveEdit, onEditLast, onSent }: Props) {
  const [text, setText] = useState(() => useApp.getState().drafts[chat.id] ?? '');
  const [tray, setTray] = useState<Tray[]>([]);
  const [emoji, setEmoji] = useState(false);
  const [saving, setSaving] = useState(false);
  const enterSends = usePreferences((preferences) => preferences.enterSends);
  const touch = useMedia(TOUCH);
  const box = useRef<HTMLTextAreaElement>(null);
  const pictures = useRef<HTMLInputElement>(null);
  const documents = useRef<HTMLInputElement>(null);
  const uploading = tray.some((item) => !item.file);
  /** What goes out as soon as its files have arrived. Any change to it takes the wish back. */
  const [wanted, setWanted] = useState<string | null>(null);
  const content = JSON.stringify([text, tray.map((item) => item.key)]);
  const waiting = wanted === content && !editing;
  const now = useRef({ tray, quote, waiting });
  now.current = { tray, quote, waiting };

  // ---- The text box -------------------------------------------------------------------------

  useLayoutEffect(() => {
    const area = box.current;
    if (!area) return;
    area.style.height = '0';
    area.style.height = `${area.scrollHeight}px`;
  }, [text]);

  // What you typed is still there when you come back, but the text of an edit is not a draft.
  const draft = useRef(text);
  if (!editing) draft.current = text;
  useEffect(() => {
    if (editing) return;
    const timer = setTimeout(() => setDraft(chat.id, text), 400);
    return () => clearTimeout(timer);
  }, [text, editing, chat.id]);
  useEffect(
    () => () => {
      const { tray, quote, waiting } = now.current;
      // A chat that was just deleted takes its draft with it.
      const exists = useApp.getState().chats[chat.id] !== undefined;
      if (exists) setDraft(chat.id, waiting ? '' : draft.current);
      if (exists && waiting) return void sendWhenReady(chat.id, draft.current, tray, quote);
      for (const item of tray) {
        item.cancel.abort();
        if (item.preview) URL.revokeObjectURL(item.preview);
      }
    },
    [chat.id],
  );

  const wasEditing = useRef<Editing | null>(null);
  const beforeEdit = useRef('');
  useEffect(() => {
    if (editing && editing.messageId !== wasEditing.current?.messageId) {
      if (!wasEditing.current) beforeEdit.current = draft.current;
      setText(editing.text);
      requestAnimationFrame(() => {
        box.current?.focus();
        box.current?.setSelectionRange(editing.text.length, editing.text.length);
      });
    } else if (!editing && wasEditing.current) setText(beforeEdit.current);
    wasEditing.current = editing;
  }, [editing]);

  useEffect(() => {
    if (quote) box.current?.focus();
  }, [quote]);

  const insert = (piece: string): void => {
    const area = box.current;
    const from = area?.selectionStart ?? text.length;
    const to = area?.selectionEnd ?? text.length;
    setText(text.slice(0, from) + piece + text.slice(to));
    requestAnimationFrame(() => {
      area?.focus();
      area?.setSelectionRange(from + piece.length, from + piece.length);
      setCaret(from + piece.length);
    });
  };

  // ---- Mentions -----------------------------------------------------------------------------

  const [caret, setCaret] = useState(0);
  const [choice, setChoice] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const mention = useMemo(() => {
    if (chat.kind !== 'group') return null;
    const match = /(?:^|[\s(])@([^\s@]{0,30})$/u.exec(text.slice(0, caret));
    if (!match) return null;
    const typed = foldText(match[1]!);
    const options = [...bots.map((bot) => ({ name: bot.name, avatar: bot.avatar })), { name: 'everyone', avatar: { text: '@', color: 10, fileId: null } }];
    const found = options.filter((option) => foldText(option.name).split(/\s+/).some((word) => word.startsWith(typed)));
    return found.length ? { at: caret - match[1]!.length - 1, typed: match[1]!, options: found } : null;
  }, [text, caret, chat.kind, bots]);
  const suggestions = mention && dismissed !== `${mention.at}` ? mention : null;
  useEffect(() => setChoice(0), [suggestions?.typed, suggestions?.at]);

  const pick = (name: string): void => {
    if (!mention) return;
    const end = mention.at + 1 + name.length + 1;
    setText(`${text.slice(0, mention.at)}@${name} ${text.slice(caret)}`);
    requestAnimationFrame(() => {
      box.current?.focus();
      box.current?.setSelectionRange(end, end);
      setCaret(end);
    });
  };

  // ---- Files --------------------------------------------------------------------------------

  const addFiles = (files: File[]): void => {
    const room = MAX_FILES - now.current.tray.length;
    if (files.length > room) toast(`You can send up to ${MAX_FILES} files at once.`);
    for (const file of files.slice(0, room)) addFile(file);
    if (!isTouch()) box.current?.focus();
  };

  const addFile = (file: File): void => {
    const key = randomId();
    const cancel = new AbortController();
    const change = (patch: Partial<Tray>): void =>
      setTray((items) => items.map((item) => (item.key === key ? { ...item, ...patch } : item)));
    const bring = async (): Promise<Attachment | null> => {
      try {
        const prepared = await prepareFile(file);
        if (cancel.signal.aborted) return null;
        const arrived = await upload(prepared, (progress) => change({ progress }), cancel.signal);
        change({ file: arrived, progress: 1 });
        return arrived;
      } catch (error) {
        if (!cancel.signal.aborted) {
          removeFile(key);
          toast(errorText(error));
        }
        return null;
      }
    };
    const preview = isPicture(file) ? URL.createObjectURL(file) : null;
    setTray((items) => [...items, { key, name: file.name, preview, progress: 0, file: null, done: bring(), cancel }]);
  };

  const removeFile = (key: string): void => {
    const item = now.current.tray.find((other) => other.key === key);
    item?.cancel.abort();
    if (item?.preview) URL.revokeObjectURL(item.preview);
    setTray((items) => items.filter((other) => other.key !== key));
  };

  const onPaste = (event: ClipboardEvent): void => {
    const files = [...event.clipboardData.files];
    // Copying from a word processor adds a picture of the text. Then the text is what counts.
    if (!files.length || event.clipboardData.getData('text/plain')) return;
    event.preventDefault();
    addFiles(files);
  };

  useImperativeHandle(ref, () => ({ focus: () => box.current?.focus(), addFiles }));

  // ---- Sending ------------------------------------------------------------------------------

  const hasContent = text.trim() !== '' || (tray.length > 0 && !editing);
  const canSend = hasContent && !saving;

  const send = async (): Promise<void> => {
    if (!canSend) return;
    if (editing) {
      const changed = text.trim();
      if (changed === editing.text.trim()) return onEditing(null);
      setSaving(true);
      if (await onSaveEdit(editing.messageId, changed)) onEditing(null);
      setSaving(false);
      return;
    }
    if (uploading) return setWanted(content);
    const typing = document.activeElement === box.current;
    sendMessage(chat.id, { text: text.trim(), attachments: tray.map((item) => item.file!), quote });
    for (const item of tray) if (item.preview) URL.revokeObjectURL(item.preview);
    setTray([]);
    setText('');
    draft.current = '';
    setDraft(chat.id, '');
    onQuote(null);
    setEmoji(false);
    onSent();
    // A keyboard that was closed on a phone stays closed.
    if (typing || !isTouch()) box.current?.focus();
  };

  useEffect(() => {
    if (wanted === null) return;
    if (!waiting) setWanted(null);
    else if (!uploading) void send();
  });

  const onKeyDown = (event: KeyboardEvent): void => {
    // Enter also confirms a word in Japanese, Chinese and Korean keyboards.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (suggestions) {
      const { options } = suggestions;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        setChoice((choice + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length);
        return;
      }
      const complete = foldText(options[choice]?.name ?? '') === foldText(suggestions.typed);
      if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey && !complete)) {
        event.preventDefault();
        pick(options[choice]?.name ?? options[0]!.name);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setDismissed(`${suggestions.at}`);
        return;
      }
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.altKey) {
      const wants = event.ctrlKey || event.metaKey || (enterSends && !touch);
      if (!wants) return;
      event.preventDefault();
      void send();
    } else if (event.key === 'ArrowUp' && !text && !tray.length && !editing) {
      event.preventDefault();
      onEditLast();
    } else if (event.key === 'Escape') {
      if (emoji) setEmoji(false);
      else if (editing) onEditing(null);
      else if (quote) onQuote(null);
      else return;
      event.stopPropagation();
    }
  };

  const openAttach = (button: HTMLElement): void => {
    const { left, top } = button.getBoundingClientRect();
    openMenu(
      [
        { label: 'Photos', icon: Image, onSelect: () => pictures.current?.click() },
        { label: 'Document', icon: FileText, onSelect: () => documents.current?.click() },
      ],
      { x: left, y: top - 8 },
    );
  };

  const fileInput = (input: Ref<HTMLInputElement>, accept: string): ReactNode => (
    <input
      ref={input}
      type="file"
      accept={accept}
      multiple
      hidden
      onChange={(event) => {
        addFiles([...(event.target.files ?? [])]);
        event.target.value = '';
      }}
    />
  );

  return (
    <div className="composer">
      {suggestions && (
        <div className="suggestions" role="listbox" aria-label="Mention someone">
          {suggestions.options.map((option, i) => (
            <button
              key={option.name}
              type="button"
              role="option"
              aria-selected={i === choice}
              // Keeps the keyboard open.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => pick(option.name)}
            >
              <Avatar avatar={option.avatar} size={30} />
              <span>{option.name}</span>
            </button>
          ))}
        </div>
      )}
      {emoji && (
        <div className="emoji-popup">
          <EmojiGrid onPick={insert} />
        </div>
      )}
      <div className="composer-box">
        {editing && (
          <Bar icon={Pencil} title="Change your message" onClose={() => onEditing(null)}>
            It will be answered again.
          </Bar>
        )}
        {quote && !editing && (
          <div className="composer-quote">
            <Reply size={18} aria-hidden />
            <QuoteBox quote={quote} members={bots} />
            <IconButton icon={X} label="Don’t reply" size={18} onClick={() => onQuote(null)} />
          </div>
        )}
        {tray.length > 0 && !editing && (
          <div className="tray">
            {tray.map((item) => (
              <TrayItem key={item.key} item={item} onRemove={() => removeFile(item.key)} />
            ))}
          </div>
        )}
        <div className="composer-row">
          {!editing && <IconButton icon={Plus} label="Attach" size={24} onClick={(event) => openAttach(event.currentTarget)} />}
          {!touch && <IconButton icon={Smile} label="Emoji" size={24} aria-expanded={emoji} onClick={() => setEmoji(!emoji)} />}
          <textarea
            ref={box}
            rows={1}
            value={text}
            placeholder="Message"
            aria-label="Message"
            enterKeyHint={enterSends && !touch ? 'send' : 'enter'}
            onChange={(event) => {
              setText(event.target.value);
              setCaret(event.target.selectionStart);
              setDismissed(null);
            }}
            onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
          />
          {busy && !hasContent ? (
            <button type="button" className="send stop" aria-label="Stop" title="Stop" onClick={() => void stopChat(chat.id)}>
              <Square size={16} fill="currentColor" aria-hidden />
            </button>
          ) : (
            <button
              type="button"
              className="send"
              aria-label={editing ? 'Save' : waiting ? 'Don’t send yet' : 'Send'}
              title={editing ? 'Save' : waiting ? 'Sends when the files are ready' : 'Send'}
              disabled={!canSend}
              // Keeps the keyboard open on a phone.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => (waiting ? setWanted(null) : void send())}
            >
              {waiting || saving ? <Spinner size={20} /> : <SendHorizontal size={20} fill="currentColor" aria-hidden />}
            </button>
          )}
        </div>
      </div>
      {fileInput(pictures, 'image/*')}
      {fileInput(documents, DOCUMENTS)}
    </div>
  );
}

function Bar({ icon: Icon, title, children, onClose }: { icon: LucideIcon; title: string; children: ReactNode; onClose: () => void }) {
  return (
    <div className="composer-quote">
      <Icon size={18} aria-hidden />
      <div className="quote">
        <span className="quote-main">
          <span className="quote-author">{title}</span>
          <span className="quote-text">{children}</span>
        </span>
      </div>
      <IconButton icon={X} label="Cancel" size={18} onClick={onClose} />
    </div>
  );
}

function TrayItem({ item, onRemove }: { item: Tray; onRemove: () => void }) {
  const Icon = KIND_ICONS[item.file?.kind ?? 'text'];
  const picture = item.file?.kind === 'image' ? fileUrl(item.file) : item.preview;
  return (
    <div className={picture ? 'tray-item photo' : 'tray-item'} title={item.name}>
      {picture ? (
        <img src={picture} alt={item.name} />
      ) : (
        <>
          <Icon size={26} strokeWidth={1.5} aria-hidden />
          <span className="file-main">
            <span className="file-name">{item.name}</span>
            <span className="file-facts">{item.file ? fileFacts(item.file) : `${Math.round(item.progress * 100)}%`}</span>
          </span>
        </>
      )}
      {!item.file && (
        <span className="tray-busy">
          <Spinner size={20} />
        </span>
      )}
      <button type="button" className="tray-remove" aria-label={`Remove ${item.name}`} onClick={onRemove}>
        <X size={14} aria-hidden />
      </button>
    </div>
  );
}
