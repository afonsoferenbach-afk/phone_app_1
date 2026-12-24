import { EllipsisVertical, MessageCircle, Pencil, Plug, Trash2, UserPlus, Users } from 'lucide-react';
import { useMemo, useState } from 'react';
import { colorFor, foldText, initials } from '../../shared/text.ts';
import type { Bot, ModelInfo, Provider } from '../../shared/types.ts';
import { Avatar, Empty, IconButton, Panel, Row, Spinner } from '../components/ui.tsx';
import { attempt, createBot, openChatWith } from '../lib/actions.ts';
import { api } from '../lib/api.ts';
import { PHONE, useMedia } from '../lib/device.ts';
import { useLongPress } from '../lib/longpress.ts';
import { ask, openMenu } from '../lib/overlays.ts';
import { getRoute, goHome, navigate } from '../lib/router.ts';
import { useApp } from '../lib/state.ts';
import { SearchField, ServiceModels } from './ModelList.tsx';

export const byName = (a: Bot, b: Bot): number => a.name.localeCompare(b.name);

/** Everyone you can write to: your contacts, and every model of the services you connected. */
export function ContactsPanel() {
  const phone = useMedia(PHONE);
  const bots = useApp((state) => state.bots);
  const providers = useApp((state) => state.providers);
  const [query, setQuery] = useState('');
  const [starting, setStarting] = useState<string | null>(null);
  const wanted = foldText(query.trim());
  const contacts = useMemo(
    () => Object.values(bots).filter((bot) => foldText(`${bot.name} ${bot.modelInfo?.name ?? bot.model}`).includes(wanted)).sort(byName),
    [bots, wanted],
  );
  const services = useMemo(() => Object.values(providers).sort((a, b) => a.createdAt - b.createdAt), [providers]);

  const start = async (provider: Provider, model: string, info: ModelInfo | null): Promise<void> => {
    if (starting) return;
    setStarting(model);
    await startWithModel(provider, model, info);
    setStarting(null);
  };

  return (
    <Panel title={phone ? 'Contacts' : 'New chat'} {...(phone ? {} : { back: { panel: null } })} actions={starting && <Spinner size={20} />}>
      <SearchField value={query} onChange={setQuery} placeholder="Search contacts and models" autoFocus />
      {!wanted && (
        <div className="section">
          <div className="section-body">
            <Row picture={<span className="round-icon"><Users size={22} aria-hidden /></span>} title="New group" text="Several AIs in one chat" onClick={() => navigate({ panel: 'new-group' })} />
            <Row picture={<span className="round-icon"><UserPlus size={22} aria-hidden /></span>} title="New contact" text="Give an AI a name, a job and a memory" onClick={() => navigate({ panel: 'new-contact' })} />
          </div>
        </div>
      )}
      {contacts.length > 0 && (
        <div className="section">
          <h2>Your contacts</h2>
          <div className="section-body">
            {contacts.map((bot) => (
              <ContactRow key={bot.id} bot={bot} />
            ))}
          </div>
        </div>
      )}
      {services.length > 0 && !wanted && <p className="hint pad">Tap a model to start chatting with it.</p>}
      {services.map((provider) => (
        <ServiceModels key={provider.id} provider={provider} query={query} onPick={(from, model, info) => void start(from, model, info)} first={services.length === 1 ? 12 : 5} />
      ))}
      {!services.length && !wanted && (
        <Empty icon={Plug} title="No AI connected yet">
          <p>Connect a service such as Claude or OpenAI, or a program with models on your own computer.</p>
        </Empty>
      )}
      {!wanted && (
        <div className="section">
          <div className="section-body">
            <Row picture={<span className="round-icon plain"><Plug size={20} aria-hidden /></span>} title="Connect an AI service" onClick={() => navigate({ panel: 'add-service' })} />
          </div>
        </div>
      )}
    </Panel>
  );
}

/** Opens a chat with a model. The first time, a contact with the model's name is made for it. */
export async function startWithModel(provider: Provider, model: string, info: ModelInfo | null): Promise<void> {
  const name = (info?.name ?? model).split('/').pop()!.slice(0, 60);
  const known = Object.values(useApp.getState().bots).find((bot) => bot.providerId === provider.id && bot.model === model && bot.name === name);
  if (known) return openChatWith(known.id);
  const chat = await createBot({
    name,
    providerId: provider.id,
    model,
    about: provider.name === name ? '' : provider.name,
    avatar: { text: initials(name), color: colorFor(name), fileId: null },
  });
  if (chat) navigate({ chat: chat.id, panel: null, side: null });
}

export async function deleteContact(bot: Bot): Promise<void> {
  const { chats } = useApp.getState();
  const groups = Object.values(chats).filter((chat) => chat.kind === 'group' && chat.botIds.includes(bot.id));
  const yes = await ask({
    title: `Delete ${bot.name}?`,
    text: `This deletes the contact with its instructions, its memory and your one-to-one chat.${groups.length ? ' What it wrote in groups stays there.' : ''} It can’t be undone.`,
    confirm: 'Delete',
    danger: true,
  });
  if (!yes) return;
  const open = chats[getRoute().chat ?? ''];
  if (!(await attempt(() => api('DELETE', `/bots/${bot.id}`)))) return;
  if (open?.kind === 'direct' && open.botIds[0] === bot.id) goHome();
  else if (getRoute().side?.endsWith(bot.id)) navigate({ side: null }, { replace: true });
}

function ContactRow({ bot }: { bot: Bot }) {
  const providers = useApp((state) => state.providers);
  const provider = providers[bot.providerId ?? ''];
  const menu = (at: { x: number; y: number }): void =>
    openMenu(
      [
        { label: 'Open chat', icon: MessageCircle, onSelect: () => void openChatWith(bot.id) },
        { label: 'Edit contact', icon: Pencil, onSelect: () => navigate({ panel: `contact-${bot.id}` }) },
        { label: 'Delete contact', icon: Trash2, danger: true, onSelect: () => void deleteContact(bot) },
      ],
      at,
    );
  const press = useLongPress(menu);
  return (
    <div className="row-with-button" {...press}>
      <Row
        picture={<Avatar avatar={bot.avatar} size={46} />}
        title={bot.name}
        text={bot.about || (provider ? `${bot.modelInfo?.name ?? bot.model} · ${provider.name}` : 'No model chosen yet')}
        onClick={() => void openChatWith(bot.id)}
      />
      <IconButton
        icon={EllipsisVertical}
        size={18}
        label={`Options for ${bot.name}`}
        onClick={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          menu({ x: box.right - 200, y: box.bottom });
        }}
      />
    </div>
  );
}
