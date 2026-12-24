import { describe, expect, it } from 'vitest';
import type { ModelInfo } from '../src/shared/types.ts';
import { startWorld } from './harness.ts';
import { pieces, type Wire } from './mock-ai.ts';

const MODELS: Record<Wire, string> = {
  anthropic: 'claude-test-large',
  openai: 'gpt-9',
  gemini: 'gemini-9-pro',
  ollama: 'deep-thinker:8b',
  compatible: 'maker/chat-model',
};
const WIRES = Object.keys(MODELS) as Wire[];

const ANSWER = 'Olá! 你好 👋🏽 — here is a **longer** answer, so that it arrives in many pieces.';

describe.each(WIRES)('%s', (wire) => {
  it('lists models, holds a conversation and shows thinking', async () => {
    const { me, ai } = await startWorld();
    ai.respond = () => ({
      steps: [{ thinking: 'Let me think. ' }, { thinking: 'Done.' }, ...pieces(ANSWER, 3)],
      usage: { input: 123, output: 45 },
    });
    const provider = await me.addProvider(ai, wire);
    expect(provider).toMatchObject({ status: 'ok', hasKey: true, keyTail: '1234' });

    const models = await me.ok<ModelInfo[]>('GET', `/api/providers/${provider.id}/models`);
    expect(models.map((model) => model.id)).toContain(MODELS[wire]);
    expect(models.map((model) => model.id).join()).not.toMatch(/embed|whisper|image|gone/);

    const { chat } = await me.addBot(provider, MODELS[wire], { instructions: 'Talk like a pirate.' });
    await me.send(chat.id, 'Hello there');
    const [question, answer] = await me.settled(chat.id, 2);
    expect(question).toMatchObject({ role: 'user', status: 'read', authorName: 'Sam' });
    expect(answer).toMatchObject({
      role: 'bot',
      status: 'done',
      text: ANSWER,
      thinking: 'Let me think. Done.',
      error: null,
      meta: { inputTokens: 123, outputTokens: 45, model: MODELS[wire] },
    });
    // What the live connection built up piece by piece is the same as what was saved.
    expect(me.messages.get(answer!.id)).toMatchObject({ text: ANSWER, status: 'done' });

    const { body, headers } = ai.last;
    const sent = JSON.stringify(body);
    expect(sent).toContain('Talk like a pirate.');
    expect(sent).toContain('Hello there');
    expect(JSON.stringify(headers)).toContain('test-key-1234');
    expect(sent).not.toContain('test-key-1234');

    // The next message carries the whole conversation, in turns.
    await me.send(chat.id, 'And then?');
    await me.settled(chat.id, 4);
    const turns: { role: string }[] = ai.last.body.contents ?? ai.last.body.input ?? ai.last.body.messages;
    const roles = turns.map((turn) => turn.role).filter((role) => role !== 'system');
    expect(roles).toEqual(['user', wire === 'gemini' ? 'model' : 'assistant', 'user']);
    expect(JSON.stringify(ai.last.body)).toContain('longer');
  });

  it('explains a wrong key, and does not save it', async () => {
    const { me, ai } = await startWorld();
    ai.apiKey = 'right-key';
    const answer = await me.call<{ error: string; code: string }>('POST', '/api/providers', {
      presetId: wire === 'compatible' ? 'custom' : wire,
      baseUrl: ai.url(wire),
      apiKey: 'wrong-key',
    });
    expect(answer.status).toBe(422);
    expect(answer.body.code).toBe('auth');
    expect(answer.body.error).toMatch(/didn’t accept the API key/);
    expect(me.events.filter((event) => event.type === 'provider')).toHaveLength(0);
  });

  it('keeps what was written when the connection breaks', async () => {
    const { me, ai } = await startWorld();
    ai.respond = () => ({ steps: [{ text: 'This is the first half' }, { wait: 80, hangUp: true }] });
    const provider = await me.addProvider(ai, wire);
    const { chat } = await me.addBot(provider, MODELS[wire]);
    await me.send(chat.id, 'Hi');
    const [, answer] = await me.settled(chat.id, 2);
    expect(answer).toMatchObject({ status: 'error', text: 'This is the first half', error: { code: 'network' } });
  });

  it('says when a reply was cut off at the length limit', async () => {
    const { me, ai } = await startWorld();
    ai.respond = () => ({ steps: [{ text: 'And so on and' }], finish: 'length' });
    const provider = await me.addProvider(ai, wire);
    const { chat } = await me.addBot(provider, MODELS[wire]);
    await me.send(chat.id, 'Tell me everything');
    const [, answer] = await me.settled(chat.id, 2);
    expect(answer).toMatchObject({ status: 'done', text: 'And so on and' });
    expect(answer!.meta.notice).toMatch(/cut off/);
  });

  it('reports an error in the middle of a reply', async () => {
    const { me, ai } = await startWorld();
    ai.respond = () => ({
      steps: [{ text: 'Well' }, { wait: 60, error: { type: 'overloaded_error', message: 'Overloaded' } }],
    });
    const provider = await me.addProvider(ai, wire);
    const { chat } = await me.addBot(provider, MODELS[wire]);
    await me.send(chat.id, 'Hi');
    const [, answer] = await me.settled(chat.id, 2);
    expect(answer!.status).toBe('error');
    expect(answer!.text).toBe('Well');
    expect(answer!.error!.message).toMatch(/busy|problem/);
  });

  it('stops the service at once when you press stop', async () => {
    const { me, ai } = await startWorld();
    ai.respond = () => ({ steps: pieces('word '.repeat(500), 5, 20) });
    const provider = await me.addProvider(ai, wire);
    const { chat } = await me.addBot(provider, MODELS[wire]);
    await me.send(chat.id, 'Talk');
    await expect.poll(() => [...me.messages.values()].find((m) => m.role === 'bot')?.text.length ?? 0).toBeGreaterThan(10);
    await me.ok('POST', `/api/chats/${chat.id}/stop`);
    const [, answer] = await me.settled(chat.id, 2);
    expect(answer!.status).toBe('stopped');
    await expect.poll(() => ai.last.aborted).toBe(true);
    const { text } = answer!;
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect((await me.settled(chat.id, 2))[1]!.text).toBe(text);
  });
});
