import { describe, expect, it } from 'vitest';
import type { Chat, Message } from '../src/shared/types.ts';
import { startWorld, until, type World } from './harness.ts';
import { type MockRequest, pieces } from './mock-ai.ts';

/** What the model was told, as "role: text" lines. */
function heard(request: MockRequest): string[] {
  return request.body.messages
    .filter((message: { role: string }) => message.role !== 'system')
    .map((message: { role: string; content: unknown }) =>
      `${message.role}: ${typeof message.content === 'string' ? message.content : JSON.stringify(message.content)}`,
    );
}

const system = (request: MockRequest): string => request.body.messages[0].content;

async function oneBot(world: World) {
  const provider = await world.me.addProvider(world.ai, 'compatible');
  return { provider, ...(await world.me.addBot(provider, 'maker/chat-model')) };
}

async function group(world: World, names: string[], options: Partial<Chat> = {}) {
  const provider = await world.me.addProvider(world.ai, 'compatible');
  const bots = [];
  for (const name of names) {
    bots.push((await world.me.addBot(provider, `maker/${name.toLowerCase().replace(/ /g, '-')}`, { name })).bot);
  }
  const chat = await world.me.ok<Chat>('POST', '/api/chats', {
    name: 'Team',
    botIds: bots.map((bot) => bot.id),
    ...options,
  });
  return { provider, bots, chat };
}

const talk = (messages: Message[]): string[] =>
  messages.filter((m) => m.role !== 'event').map((m) => `${m.role === 'user' ? 'me' : m.authorName}: ${m.text}`);

describe('one-to-one chats', () => {
  it('answers two quick messages with one reply', async () => {
    const world = await startWorld();
    const { me, ai } = world;
    ai.respond = (request) => ({ steps: [{ wait: 150, text: `Heard ${heard(request).length} turn(s)` }] });
    const { chat } = await oneBot(world);
    await me.send(chat.id, 'Hi');
    await until(() => ai.requests.length === 1);
    await me.send(chat.id, 'Can you help?');
    const messages = await me.settled(chat.id, 3);
    expect(talk(messages)).toEqual(['me: Hi', 'me: Can you help?', 'Luna: Heard 1 turn(s)']);
    expect(ai.requests).toHaveLength(2);
    expect(ai.requests[0]!.aborted).toBe(true);
    expect(heard(ai.requests[1]!)).toEqual(['user: Hi\n\nCan you help?']);
    expect(messages.every((m) => m.role === 'bot' || m.status === 'read')).toBe(true);
  });

  it('finishes a reply that has begun before answering the next message', async () => {
    const world = await startWorld();
    const { me, ai } = world;
    let calls = 0;
    ai.respond = () => (++calls === 1 ? { steps: pieces('A fairly long first answer', 2, 15) } : { steps: [{ text: 'Second' }] });
    const { chat } = await oneBot(world);
    await me.send(chat.id, 'One');
    await until(() => [...me.messages.values()].some((m) => m.status === 'streaming'));
    await me.send(chat.id, 'Two');
    const messages = await me.settled(chat.id, 4);
    expect(talk(messages)).toEqual(['me: One', 'Luna: A fairly long first answer', 'me: Two', 'Luna: Second']);
    expect(heard(ai.last)).toEqual(['user: One', 'assistant: A fairly long first answer', 'user: Two']);
  });

  it('creates one message when a phone sends the same one twice', async () => {
    const world = await startWorld();
    const { me } = world;
    const { chat } = await oneBot(world);
    const clientId = 'same-id';
    const [a, b] = await Promise.all([me.send(chat.id, 'Hello', { clientId }), me.send(chat.id, 'Hello', { clientId })]);
    expect(a.id).toBe(b.id);
    expect(await me.settled(chat.id, 2)).toHaveLength(2);
  });

  it('writes a reply again in the same place', async () => {
    const world = await startWorld();
    const { me, ai } = world;
    let calls = 0;
    ai.respond = () => ({ steps: [{ text: `Answer ${++calls}` }] });
    const { chat } = await oneBot(world);
    await me.send(chat.id, 'First');
    const [, first] = await me.settled(chat.id, 2);
    await me.send(chat.id, 'Second');
    await me.settled(chat.id, 4);
    await me.ok('POST', `/api/messages/${first!.id}/retry`);
    const messages = await me.settled(chat.id, 4);
    expect(talk(messages)).toEqual(['me: First', 'Luna: Answer 3', 'me: Second', 'Luna: Answer 2']);
    expect(heard(ai.last)).toEqual(['user: First']);
  });

  it('answers again after your last message is edited', async () => {
    const world = await startWorld();
    const { me, ai } = world;
    ai.respond = (request) => ({ steps: [{ text: `You said: ${heard(request).at(-1)}` }] });
    const { chat } = await oneBot(world);
    const first = await me.send(chat.id, 'Helo');
    await me.settled(chat.id, 2);
    await me.ok('PATCH', `/api/messages/${first.id}`, { text: 'Hello' });
    const messages = await me.settled(chat.id, 2);
    expect(talk(messages)).toEqual(['me: Hello', 'Luna: You said: user: Hello']);
    expect(messages[0]).toMatchObject({ edited: true, status: 'read' });

    await me.send(chat.id, 'Next');
    await me.settled(chat.id, 4);
    const refused = await me.call('PATCH', `/api/messages/${first.id}`, { text: 'Too late' });
    expect(refused.status).toBe(409);
  });

  it('removes the waiting reply when you stop before it begins', async () => {
    const world = await startWorld();
    const { me, ai } = world;
    ai.respond = () => ({ steps: [{ wait: 5000, text: 'Too late' }] });
    const { chat } = await oneBot(world);
    await me.send(chat.id, 'Hi');
    await until(() => ai.requests.length === 1);
    expect(me.events.some((e) => e.type === 'chat' && e.chat.typing.length === 1)).toBe(true);
    await me.ok('POST', `/api/chats/${chat.id}/stop`);
    const { messages } = await me.page(chat.id);
    expect(messages).toHaveLength(1);
    await until(() => ai.last.aborted);
    const last = me.events.filter((e) => e.type === 'chat').at(-1)!;
    expect(last.type === 'chat' && last.chat.typing).toEqual([]);
  });

  it('forgets everything above a new topic', async () => {
    const world = await startWorld();
    const { me, ai } = world;
    const { chat } = await oneBot(world);
    await me.send(chat.id, 'My secret is 42');
    await me.settled(chat.id, 2);
    await me.ok('POST', `/api/chats/${chat.id}/topic`);
    await me.ok('POST', `/api/chats/${chat.id}/topic`);
    await me.send(chat.id, 'What is my secret?');
    const messages = await me.settled(chat.id, 5);
    expect(messages.filter((m) => m.event === 'topic')).toHaveLength(1);
    expect(heard(ai.last)).toEqual(['user: What is my secret?']);
  });

  it('puts instructions, memory, your profile and quotes into the request', async () => {
    const world = await startWorld();
    const { me, ai } = world;
    const { bot, chat } = await oneBot(world);
    await me.ok('PATCH', '/api/settings', { profileAbout: 'I live in Porto.', timeZone: 'Europe/Lisbon' });
    await me.ok('PATCH', `/api/bots/${bot.id}`, { instructions: 'Answer in rhymes.' });
    await me.ok('POST', `/api/bots/${bot.id}/memory`, { note: 'Sam likes\ntea.' });
    await me.ok('POST', `/api/bots/${bot.id}/memory`, { note: 'Has a cat.' });
    await me.send(chat.id, 'Hi');
    const [, answer] = await me.settled(chat.id, 2);
    await me.send(chat.id, 'Explain', { replyTo: answer!.id });
    const messages = await me.settled(chat.id, 4);
    expect(messages[2]!.quote).toMatchObject({ authorName: 'Luna', text: 'Hello!' });
    expect(system(ai.last)).toContain('I live in Porto.');
    expect(system(ai.last)).toContain('Answer in rhymes.');
    expect(system(ai.last)).toContain('- Sam likes tea.\n- Has a cat.');
    expect(system(ai.last)).toContain('You are Luna, chatting with Sam');
    expect(heard(ai.last).at(-1)).toBe('user: [Replying to Luna: “Hello!”]\nExplain');
  });

  it('counts unread messages until you read them', async () => {
    const world = await startWorld();
    const { me } = world;
    const { chat } = await oneBot(world);
    await me.send(chat.id, 'Hi');
    const messages = await me.settled(chat.id, 2);
    const latest = () => me.events.flatMap((e) => (e.type === 'chat' && e.chat.id === chat.id ? [e.chat] : [])).at(-1)!;
    await until(() => latest().unread === 1);
    expect(latest().lastMessage).toMatchObject({ text: 'Hello!', role: 'bot' });
    me.socket!.send(JSON.stringify({ type: 'read', chatId: chat.id, seq: messages[1]!.seq }));
    await until(() => latest().unread === 0);
  });

  it('marks unfinished replies after a crash, and can write them again', async () => {
    const world = await startWorld();
    const { me, ai } = world;
    ai.respond = () => ({ steps: [{ text: 'Half of' }, { wait: 10_000, text: ' it' }] });
    const { chat } = await oneBot(world);
    await me.send(chat.id, 'Hi');
    await until(() => [...me.messages.values()].some((m) => m.text === 'Half of'));
    await world.restart();
    ai.respond = () => ({ steps: [{ text: 'All of it' }] });
    const [, answer] = await me.settled(chat.id, 2);
    expect(answer).toMatchObject({ status: 'interrupted', text: 'Half of' });
    await me.ok('POST', `/api/messages/${answer!.id}/retry`);
    expect((await me.settled(chat.id, 2))[1]).toMatchObject({ status: 'done', text: 'All of it' });
  });

  it('explains when a contact has no service', async () => {
    const { me } = await startWorld();
    const { chat } = await me.addBot(null, '');
    await me.send(chat.id, 'Hi');
    const [question, answer] = await me.settled(chat.id, 2);
    expect(question!.status).toBe('sent');
    expect(answer).toMatchObject({ status: 'error', error: { code: 'no_provider' } });
  });

  it('keeps going while messages are deleted and chats are cleared', async () => {
    const world = await startWorld();
    const { me, ai } = world;
    ai.respond = () => ({ steps: pieces('slowly '.repeat(100), 7, 10) });
    const { bot, chat } = await oneBot(world);
    await me.send(chat.id, 'Hi');
    const reply = await until(() => [...me.messages.values()].find((m) => m.status === 'streaming'));
    await me.ok('POST', `/api/chats/${chat.id}/delete-messages`, { ids: [reply.id] });
    await until(() => ai.last.aborted);
    expect((await me.page(chat.id)).messages).toHaveLength(1);

    await me.send(chat.id, 'Again');
    await until(() => [...me.messages.values()].some((m) => m.status === 'streaming'));
    await me.ok('POST', `/api/chats/${chat.id}/clear`, {});
    expect((await me.page(chat.id)).messages).toHaveLength(0);

    await me.send(chat.id, 'And again');
    await until(() => ai.requests.length === 3);
    await me.ok('DELETE', `/api/bots/${bot.id}`);
    await until(() => ai.last.aborted);
    expect((await me.call('GET', `/api/chats/${chat.id}/messages`)).status).toBe(404);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(me.events.at(-1)!.type).toBe('bot-deleted');
  });
});

describe('groups', () => {
  it('lets everyone answer in turn, and each one hears the others', async () => {
    const world = await startWorld();
    const { me, ai } = world;
    ai.respond = (request) => ({ steps: [{ text: `I am ${request.model.split('/')[1]}` }] });
    const { chat } = await group(world, ['Luna', 'Max', 'Ada']);
    await me.send(chat.id, 'Who are you?');
    const messages = await me.settled(chat.id, 5);
    expect(talk(messages)).toEqual(['me: Who are you?', 'Luna: I am luna', 'Max: I am max', 'Ada: I am ada']);
    expect(messages[0]).toMatchObject({ role: 'event', text: 'You created the group with Luna, Max and Ada' });
    expect(heard(ai.requests[2]!)).toEqual(['user: Sam: Who are you?\n\nLuna: I am luna\n\nMax: I am max']);
    expect(system(ai.requests[2]!)).toContain('other AI assistants: Luna and Max');

    // Its own earlier message comes back as its own words, without a name.
    await me.send(chat.id, '@Max and now?');
    await me.settled(chat.id, 7);
    expect(ai.last.model).toBe('maker/max');
    expect(heard(ai.last)).toEqual([
      'user: Sam: Who are you?\n\nLuna: I am luna',
      'assistant: I am max',
      'user: Ada: I am ada\n\nSam: @Max and now?',
    ]);
  });

  it('answers all at once when the group is set to it', async () => {
    const world = await startWorld();
    const { me, ai } = world;
    let running = 0;
    let most = 0;
    ai.respond = async () => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 100));
      running--;
      return { steps: [{ text: 'Hi' }] };
    };
    const { chat } = await group(world, ['Luna', 'Max', 'Ada'], { turns: 'together' });
    await me.send(chat.id, 'Hello');
    await me.settled(chat.id, 5);
    expect(most).toBe(3);
    for (const request of ai.requests) expect(heard(request)).toEqual(['user: Sam: Hello']);
  });

  it('waits for a mention or a reply when the group is set to it', async () => {
    const world = await startWorld();
    const { me, ai } = world;
    ai.respond = (request) => ({ steps: [{ text: `I am ${request.model.split('/')[1]}` }] });
    const { chat } = await group(world, ['Dr Strange', 'Max'], { respond: 'mentions' });
    await me.send(chat.id, 'Just a note to myself, mail me at sam@max.com');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(ai.requests).toHaveLength(0);

    await me.send(chat.id, 'What do you say, @dr strange?');
    let messages = await me.settled(chat.id, 4);
    expect(messages.at(-1)!.authorName).toBe('Dr Strange');

    await me.send(chat.id, 'Go on', { replyTo: messages.at(-1)!.id });
    messages = await me.settled(chat.id, 6);
    expect(messages.at(-1)!.authorName).toBe('Dr Strange');

    await me.send(chat.id, '@everyone thanks');
    messages = await me.settled(chat.id, 9);
    expect(messages.slice(-2).map((m) => m.authorName)).toEqual(['Dr Strange', 'Max']);
  });

  it('lets bots bring each other in, but not forever', async () => {
    const world = await startWorld();
    const { me, ai } = world;
    ai.respond = (request) => ({ steps: [{ text: request.model.endsWith('luna') ? 'What about you, @Max?' : 'No, you, @Luna!' }] });
    const { chat } = await group(world, ['Luna', 'Max'], { respond: 'mentions', botsCanMention: true });
    await me.send(chat.id, '@Luna start');
    const messages = await me.settled(chat.id, 8);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect((await me.settled(chat.id, 8)).length).toBe(messages.length);
    expect(ai.requests).toHaveLength(6);

    await me.ok('PATCH', `/api/chats/${chat.id}`, { botsCanMention: false });
    await me.send(chat.id, '@Luna again');
    await me.settled(chat.id, 10);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(ai.requests).toHaveLength(7);
  });

  it('adds what is still open to a new message in the middle of a round', async () => {
    const world = await startWorld();
    const { me, ai } = world;
    ai.respond = (request) => ({ steps: pieces(`I am ${request.model.split('/')[1]}`, 2, 25) });
    const { chat } = await group(world, ['Luna', 'Max', 'Ada'], { respond: 'mentions' });
    await me.send(chat.id, '@Luna @Max first');
    await until(() => [...me.messages.values()].some((m) => m.status === 'streaming' && m.authorName === 'Luna'));
    await me.send(chat.id, '@Ada second');
    const messages = await me.settled(chat.id, 6);
    expect(talk(messages)).toEqual(['me: @Luna @Max first', 'Luna: I am luna', 'me: @Ada second', 'Max: I am max', 'Ada: I am ada']);
  });

  it('goes on with the next bot when one of them fails or leaves', async () => {
    const world = await startWorld();
    const { me, ai } = world;
    ai.respond = (request) =>
      request.model.endsWith('luna')
        ? { status: 400, error: { error: { message: 'Bad luck' } } }
        : { steps: pieces('Fine here', 2, 20) };
    const { chat, bots } = await group(world, ['Luna', 'Max', 'Ada']);
    await me.send(chat.id, 'Hello');
    await until(() => [...me.messages.values()].some((m) => m.status === 'streaming' && m.authorName === 'Max'));
    await me.ok('PATCH', `/api/chats/${chat.id}`, { botIds: [bots[0]!.id, bots[2]!.id] });
    const messages = await me.settled(chat.id, 6);
    const replies = messages.filter((m) => m.role === 'bot');
    expect(replies.map((m) => [m.authorName, m.status])).toEqual([['Luna', 'error'], ['Max', 'stopped'], ['Ada', 'done']]);
    expect(replies[0]!.error).toMatchObject({ code: 'bad_request', detail: 'Bad luck' });
    expect(messages.some((m) => m.text === 'You removed Max')).toBe(true);
  });
});
