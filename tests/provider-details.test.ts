import { describe, expect, it } from 'vitest';
import type { Attachment, ModelInfo, Provider } from '../src/shared/types.ts';
import { describeError, isContextError, readErrorBody } from '../src/server/providers/errors.ts';
import { isLocalAddress } from '../src/shared/address.ts';
import { prettyOpenAiName } from '../src/server/providers/openai.ts';
import { ThinkSplitter } from '../src/server/providers/think.ts';
import type { Connection } from '../src/server/providers/types.ts';
import { startWorld, until } from './harness.ts';
import { PNG, pdf } from './samples.ts';

const CLOUD: Connection = { kind: 'compatible', presetId: 'custom', name: 'Acme', baseUrl: 'https://x.test', apiKey: 'k', local: false };

describe('thinking between tags', () => {
  /** Feeds text in pieces of every size, because a stream can cut it anywhere. */
  function split(text: string): { thinking: string; text: string }[] {
    return [1, 2, 3, 5, 8, 1000].map((size) => {
      const splitter = new ThinkSplitter();
      const result = { thinking: '', text: '' };
      const take = (events: Iterable<{ type: string; text?: string }>): void => {
        for (const event of events) {
          if (event.type === 'text') result.text += event.text;
          else if (event.type === 'thinking') result.thinking += event.text;
          else {
            result.thinking += result.text;
            result.text = '';
          }
        }
      };
      for (let i = 0; i < text.length; i += size) take(splitter.push(text.slice(i, i + size)));
      take(splitter.end());
      return { thinking: result.thinking.trim(), text: result.text.trim() };
    });
  }

  it.each([
    ['<think>Hmm, 1 < 2.</think>\n\nIt is **2**.', 'Hmm, 1 < 2.', 'It is **2**.'],
    ['\n<think>\n\n</think>\n\nNo thinking.', '', 'No thinking.'],
    ['<thinking>Deep</thinking>Answer with <think> inside', 'Deep', 'Answer with <think> inside'],
    ['Reasoning without a start.\n</think>\n\nThe answer.', 'Reasoning without a start.', 'The answer.'],
    ['Plain answer, a < b, <b>bold</b>.', '', 'Plain answer, a < b, <b>bold</b>.'],
    ['The tag `</think>` ends it. </think> is odd.', '', 'The tag `</think>` ends it. </think> is odd.'],
    ['Like this:\n```\n<think>\nx\n</think>\n```\nDone', '', 'Like this:\n```\n<think>\nx\n</think>\n```\nDone'],
    ['<think>Cut off before the en', 'Cut off before the en', ''],
    ['Ends with <', '', 'Ends with <'],
    ['<th', '', '<th'],
  ])('%j', (input, thinking, text) => {
    for (const result of split(input)) expect(result).toEqual({ thinking, text });
  });
});

describe('error messages', () => {
  it.each([
    ['{"error":{"message":"Bad","type":"invalid_request_error","code":"oops"}}', 'Bad', 'oops'],
    ['{"error":"model \\"x\\" not found"}', 'model "x" not found', null],
    ['{"detail":[{"loc":["body"],"msg":"Field required","type":"missing"}]}', 'Field required', 'missing'],
    ['{"object":"error","message":"Unauthorized","request_id":"1"}', 'Unauthorized', null],
    ['[{"error":{"code":400,"message":"Nope","status":"INVALID_ARGUMENT","details":[{"reason":"API_KEY_INVALID"}]}}]', 'Nope', 'API_KEY_INVALID'],
    ['<html><body><h1>502 Bad Gateway</h1></body></html>', '502 Bad Gateway', null],
    ['', null, null],
  ])('reads %s', (body, message, code) => {
    expect(readErrorBody(body)).toEqual({ message, code });
  });

  it.each([
    'This model\'s maximum context length is 8192 tokens. However, you requested 9000 tokens',
    'prompt is too long: 210000 tokens > 200000 maximum',
    'The input token count (1100000) exceeds the maximum number of tokens allowed (1048576).',
    'the request exceeds the available context size (4096 tokens), try increasing it',
    'Please reduce the length of the messages or completion.',
    'Request too large for model `x` on tokens per minute (TPM): Limit 6000, Requested 7000',
    'This model\'s maximum prompt length is 131072 but the request contains 140000 tokens.',
    'Prompt contains 40000 tokens, too large for model with 32768 maximum context length',
  ])('knows that this is about length: %s', (message) => {
    expect(isContextError(message)).toBe(true);
    expect(describeError(CLOUD, { status: 400, message, code: null, model: 'x' }).code).toBe('context_length');
  });

  it.each([
    [401, null, 'x', 'auth'],
    [403, null, 'Your API key is invalid', 'auth'],
    [403, null, 'Country not supported', 'permission'],
    [402, null, 'Insufficient credits', 'billing'],
    [429, 'insufficient_quota', 'You exceeded your current quota', 'billing'],
    [429, 'RESOURCE_EXHAUSTED', 'You exceeded your current quota, please check your plan and billing details', 'rate_limit'],
    [413, null, 'Request too large for model `x` on tokens per minute (TPM): Limit 6000', 'context_length'],
    [404, 'model_not_found', 'The model `x` does not exist', 'not_found'],
    [500, null, 'Internal error', 'server'],
    [529, 'overloaded_error', 'Overloaded', 'overloaded'],
    [null, 'overloaded_error', 'Overloaded', 'overloaded'],
    [400, null, 'Unknown parameter', 'bad_request'],
  ])('%s %s %s → %s', (status, code, message, expected) => {
    expect(describeError(CLOUD, { status, code, message, model: 'x' }).code).toBe(expected);
  });
});

describe('small things', () => {
  it('knows local addresses', () => {
    for (const url of ['http://localhost:1', 'http://127.0.0.1:1', 'http://192.168.1.4', 'http://10.0.0.1', 'http://172.20.1.1', 'http://mac.local:1', 'http://[::1]:1', 'http://box:11434', 'http://100.64.0.1']) {
      expect(isLocalAddress(url), url).toBe(true);
    }
    for (const url of ['https://api.openai.com', 'http://8.8.8.8', 'https://172.32.0.1', 'https://100.128.0.1', 'nonsense']) {
      expect(isLocalAddress(url), url).toBe(false);
    }
  });

  it('writes OpenAI model names nicely', () => {
    expect(prettyOpenAiName('gpt-6.1-mini-2026-08-07')).toBe('GPT-6.1 mini (2026-08-07)');
    expect(prettyOpenAiName('gpt-6')).toBe('GPT-6');
    expect(prettyOpenAiName('o4-mini')).toBe('o4-mini');
    expect(prettyOpenAiName('chatgpt-9o-latest')).toBe('ChatGPT-9o latest');
  });
});

describe('Claude', () => {
  it('sends only what each model accepts', async () => {
    const { me, ai } = await startWorld();
    const provider = await me.addProvider(ai, 'anthropic');
    const large = await me.addBot(provider, 'claude-test-large', { effort: 'high', showThinking: true });
    expect(large.bot.modelInfo).toMatchObject({ images: true, pdfs: true, efforts: ['low', 'medium', 'high', 'max'], contextLength: 200_000 });
    await me.send(large.chat.id, 'Hi');
    await me.settled(large.chat.id, 2);
    expect(ai.last.body).toMatchObject({
      model: 'claude-test-large',
      max_tokens: 32_000,
      thinking: { type: 'adaptive', display: 'summarized' },
      output_config: { effort: 'high' },
      fallbacks: 'default',
      cache_control: { type: 'ephemeral' },
      stream: true,
    });
    expect(ai.last.headers['anthropic-beta']).toContain('server-side-fallback-2026-07-01');
    expect(ai.last.body).not.toHaveProperty('temperature');

    const small = await me.addBot(provider, 'claude-test-small', { name: 'Mini', temperature: 1 });
    await me.send(small.chat.id, 'Hi');
    await me.settled(small.chat.id, 2);
    for (const field of ['thinking', 'output_config', 'fallbacks', 'temperature']) expect(ai.last.body).not.toHaveProperty(field);
  });

  it('shows a refusal without the unfinished text, and leaves it out afterwards', async () => {
    const { me, ai } = await startWorld();
    ai.respond = () => ({ steps: [{ text: 'Well, first you' }], finish: 'refusal', explanation: 'Not allowed.' });
    const provider = await me.addProvider(ai, 'anthropic');
    const { chat } = await me.addBot(provider, 'claude-test-large');
    await me.send(chat.id, 'Something bad');
    const [, answer] = await me.settled(chat.id, 2);
    expect(answer).toMatchObject({ status: 'error', text: '', error: { code: 'refusal', detail: 'Not allowed.' } });
    ai.respond = () => ({ steps: [{ text: 'Sure' }] });
    await me.send(chat.id, 'Something good');
    await me.settled(chat.id, 4);
    expect(ai.last.body.messages).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'Something bad\n\nSomething good' }] },
    ]);
  });

  it('says when another model answered', async () => {
    const { me, ai } = await startWorld();
    ai.respond = () => ({ steps: [{ text: 'One, ' }, { fallbackTo: 'claude-test-old' }, { text: 'two.' }] });
    const provider = await me.addProvider(ai, 'anthropic');
    const { chat } = await me.addBot(provider, 'claude-test-large');
    await me.send(chat.id, 'Count');
    const [, answer] = await me.settled(chat.id, 2);
    expect(answer).toMatchObject({ status: 'done', text: 'One, two.', meta: { answeredBy: 'claude-test-old' } });
    expect(answer!.meta.notice).toContain('Claude Test Large declined');
  });
});

describe('services that are picky about a request', () => {
  it('repeats it without the field they refuse', async () => {
    const { me, ai } = await startWorld();
    const refused: string[] = [];
    ai.respond = ({ body }) => {
      for (const field of ['stream_options', 'temperature']) {
        if (field in body) {
          refused.push(field);
          return { status: 400, error: { error: { message: `Unsupported parameter: '${field}'` } } };
        }
      }
      if (body.messages[0].role === 'system') {
        refused.push('system');
        return { status: 500, error: { error: { message: 'System role not supported' } } };
      }
      return { steps: [{ text: 'At last' }] };
    };
    const provider = await me.addProvider(ai, 'compatible');
    const { chat } = await me.addBot(provider, 'maker/chat-model', { temperature: 0.5, instructions: 'Be brief.' });
    await me.send(chat.id, 'Hi');
    const [, answer] = await me.settled(chat.id, 2);
    expect(answer).toMatchObject({ status: 'done', text: 'At last' });
    expect(refused).toEqual(['stream_options', 'temperature', 'system']);
    expect(ai.last.body.messages).toHaveLength(1);
    expect(ai.last.body.messages[0].content).toMatch(/Be brief\.[\s\S]*---\n\nHi$/);
  });

  it('understands Mistral’s pieces, <think> tags and answers in one go', async () => {
    const { me, ai } = await startWorld();
    const provider = await me.addProvider(ai, 'compatible');
    const { chat } = await me.addBot(provider, 'maker/chat-model');
    ai.respond = () => ({ steps: [{ text: '<thi' }, { text: 'nk>Secret</th' }, { text: 'ink>\n\nOpen' }] });
    await me.send(chat.id, '1');
    expect((await me.settled(chat.id, 2))[1]).toMatchObject({ text: 'Open', thinking: 'Secret' });
    ai.respond = () => ({ steps: [{ text: 'All at once' }], plainJson: true });
    await me.send(chat.id, '2');
    expect((await me.settled(chat.id, 4))[3]).toMatchObject({ text: 'All at once', status: 'done' });
    ai.respond = () => ({
      steps: [
        { text: [{ type: 'thinking', thinking: [{ type: 'text', text: 'Hmm' }] }] as never },
        { text: [{ type: 'text', text: 'Bonjour' }] as never },
      ],
    });
    await me.send(chat.id, '3');
    expect((await me.settled(chat.id, 6))[5]).toMatchObject({ text: 'Bonjour', thinking: 'Hmm' });
  });

  it('moves text to the thinking when the opening tag was missing', async () => {
    const { me, ai } = await startWorld();
    ai.respond = () => ({ steps: [{ text: 'I should greet.\n' }, { wait: 60, text: '</think>\n\n' }, { text: 'Hello, ' }, { wait: 60, text: 'Sam' }] });
    const provider = await me.addProvider(ai, 'ollama');
    const { chat } = await me.addBot(provider, 'deep-thinker:8b');
    await me.send(chat.id, 'Hi');
    const [, answer] = await me.settled(chat.id, 2);
    expect(answer).toMatchObject({ text: 'Hello, Sam', thinking: 'I should greet.' });
    expect(me.messages.get(answer!.id)).toMatchObject({ text: 'Hello, Sam', thinking: 'I should greet.' });
  });

  it('tries again by itself when a service is busy, but not when the key is wrong', async () => {
    const { me, ai } = await startWorld();
    let calls = 0;
    ai.respond = () =>
      ++calls < 2
        ? { status: 429, error: { error: { message: 'Slow down' } }, headers: { 'retry-after': '0' } }
        : { steps: [{ text: 'There you go' }] };
    const provider = await me.addProvider(ai, 'compatible');
    const { chat } = await me.addBot(provider, 'maker/chat-model');
    await me.send(chat.id, 'Hi');
    expect((await me.settled(chat.id, 2))[1]).toMatchObject({ text: 'There you go' });

    calls = 0;
    ai.respond = () => (calls++, { status: 401, error: { error: { message: 'Incorrect API key' } } });
    await me.send(chat.id, 'Hi again');
    expect((await me.settled(chat.id, 4))[3]).toMatchObject({ status: 'error', error: { code: 'auth' } });
    expect(calls).toBe(1);
    const status = me.events.flatMap((e) => (e.type === 'provider' ? [e.provider] : [])).at(-1);
    expect(status).toMatchObject({ status: 'error' });
  });

  it('asks OpenRouter for no more than the credit allows', async () => {
    const { me, ai } = await startWorld();
    ai.respond = ({ body }) =>
      body.max_tokens
        ? { steps: [{ text: `Up to ${body.max_tokens}` }] }
        : { status: 402, error: { error: { code: 402, message: 'This request requires more credits, or fewer max_tokens. You requested up to 65536 tokens, but can only afford 2666.' } } };
    const provider = await me.addProvider(ai, 'compatible', { presetId: 'openrouter' });
    const { chat } = await me.addBot(provider, 'maker/chat-model', { effort: null });
    await me.send(chat.id, 'Hi');
    expect((await me.settled(chat.id, 2))[1]).toMatchObject({ text: 'Up to 2666' });
  });
});

describe('model lists', () => {
  it('reads what each service tells about its models', async () => {
    const { me, ai } = await startWorld();
    ai.models.compatible = [
      {
        id: 'anthropic/claude-x', name: 'Anthropic: Claude X', created: 20, context_length: 1_000_000,
        architecture: { input_modalities: ['text', 'image', 'file'], output_modalities: ['text'] },
        pricing: { prompt: '0.000004', completion: '0.00002' }, top_provider: { max_completion_tokens: 64_000 },
        supported_parameters: ['reasoning', 'max_tokens'], reasoning: { supported_efforts: ['high', 'medium', 'low'] },
      },
      { id: 'meta/llama:free', name: 'Meta: Llama (free)', created: 30, pricing: { prompt: '0', completion: '0' }, architecture: { output_modalities: ['text'] } },
      { id: 'maker/painter', name: 'Maker: Painter', architecture: { output_modalities: ['image'] } },
      { id: 'mistral-large', capabilities: { completion_chat: true, vision: true }, max_context_length: 131_072, created: 10 },
      { id: 'mistral-embed', capabilities: { completion_chat: false } },
      { id: 'accounts/fireworks/models/deep', supports_chat: true, supports_image_input: false, context_length: 8192, created: 5 },
    ];
    const provider = await me.addProvider(ai, 'compatible', { presetId: 'openrouter' });
    const models = await me.ok<ModelInfo[]>('GET', `/api/providers/${provider.id}/models`);
    expect(models.map((m) => [m.id, m.name, m.family, m.images, m.contextLength, m.efforts.join(), m.free ?? false])).toEqual([
      ['meta/llama:free', 'Llama (free)', 'Meta', null, null, '', true],
      ['anthropic/claude-x', 'Claude X', 'Anthropic', true, 1_000_000, 'low,medium,high', false],
      ['mistral-large', 'mistral-large', undefined, true, 131_072, '', false],
      ['accounts/fireworks/models/deep', 'deep', undefined, false, 8192, '', false],
    ]);
  });

  it('fixes common mistakes in the address', async () => {
    const { me, ai } = await startWorld();
    const add = async (presetId: string, baseUrl: string): Promise<string> =>
      (await me.ok<{ provider: Provider }>('POST', '/api/providers', { presetId, baseUrl })).provider.baseUrl;
    expect(await add('custom', ai.origin)).toBe(`${ai.origin}/v1`);
    expect(await add('custom', `${ai.origin}/v1/chat/completions`)).toBe(`${ai.origin}/v1`);
    expect(await add('custom', ai.origin.replace('http://', ''))).toBe(`${ai.origin}/v1`);
    expect(await add('ollama', `${ai.origin}/v1/`)).toBe(ai.origin);
    const wrong = await me.call<{ error: string }>('POST', '/api/providers', { presetId: 'custom', baseUrl: 'ftp://x' });
    expect(wrong.body.error).toMatch(/http/);
  });

  it('can save a program that is switched off right now', async () => {
    const { me } = await startWorld();
    const input = { presetId: 'ollama', baseUrl: 'http://127.0.0.1:1' };
    const answer = await me.call<{ error: string; code: string }>('POST', '/api/providers', input);
    expect(answer.body.code).toBe('network');
    expect(answer.body.error).toMatch(/Make sure it’s open/);
    const saved = await me.ok<{ provider: Provider }>('POST', '/api/providers', { ...input, force: true });
    expect(saved.provider).toMatchObject({ status: 'error' });
  });

  it('tells apart what runs on your computer and what Ollama passes on to its cloud', async () => {
    const { me, ai } = await startWorld();
    ai.models.ollama.push(
      { name: 'big:480b-cloud', model: 'big:480b-cloud', size: 384, remote_host: 'https://ollama.com:443' },
      { name: 'renamed:latest', model: 'renamed:latest', size: 384, remote_host: 'https://ollama.com:443' },
    );
    const provider = await me.addProvider(ai, 'ollama');
    const models = await me.ok<ModelInfo[]>('GET', `/api/providers/${provider.id}/models`);
    expect(models.filter((model) => model.remote).map((model) => model.name).sort()).toEqual(['big:480b-cloud', 'renamed']);
    expect(models.find((model) => model.id === 'tinyllama:latest')).toMatchObject({ sizeBytes: 637_700_138 });
  });

  it('downloads a model with Ollama', async () => {
    const { me, ai } = await startWorld();
    const provider = await me.addProvider(ai, 'ollama');
    await me.ok('POST', `/api/providers/${provider.id}/pull`, { model: 'tinyllama' });
    const steps = () => me.events.flatMap((e) => (e.type === 'pull' ? [e.pull] : []));
    await until(() => steps().at(-1)?.state === 'done');
    ai.pull = () => [{ status: 'pulling manifest' }, { error: 'pull model manifest: file does not exist' }];
    await me.ok('POST', `/api/providers/${provider.id}/pull`, { model: 'nope' });
    await until(() => steps().at(-1)?.state === 'error');
    expect(steps().at(-1)!.error).toBe('Ollama has no model called “nope”.');
  });
});

describe('pictures and files', () => {
  const upload = async (world: Awaited<ReturnType<typeof startWorld>>, name: string, data: Uint8Array): Promise<Attachment> =>
    world.me.ok('POST', `/api/files?name=${encodeURIComponent(name)}&width=2&height=3`, data);

  it.each(['anthropic', 'openai', 'gemini', 'ollama', 'compatible'] as const)('%s gets them in its own format', async (wire) => {
    const world = await startWorld();
    const { me, ai } = world;
    const provider = await me.addProvider(ai, wire);
    const model = { anthropic: 'claude-test-large', openai: 'gpt-9', gemini: 'gemini-9-pro', ollama: 'custom-vision', compatible: 'maker/chat-model' }[wire];
    const { chat } = await me.addBot(provider, model);
    const files = [
      await upload(world, 'cat.png', PNG),
      await upload(world, 'report.pdf', pdf('Quarterly numbers')),
      await upload(world, 'notes.txt', new TextEncoder().encode('Buy milk')),
    ];
    expect(files.map((f) => [f.kind, f.width, f.pages])).toEqual([['image', 2, null], ['pdf', null, 1], ['text', null, null]]);
    await me.send(chat.id, 'What are these?', { attachmentIds: files.map((f) => f.id) });
    const [question] = await me.settled(chat.id, 2);
    expect(question!.attachments).toHaveLength(3);
    const sent = JSON.stringify(ai.last.body);
    const base64 = Buffer.from(PNG).toString('base64');
    expect(sent).toContain('Buy milk');
    expect(sent).toContain('notes.txt');
    switch (wire) {
      case 'anthropic':
        expect(sent).toContain(`{"type":"image","source":{"type":"base64","media_type":"image/png","data":"${base64}"}}`);
        expect(sent).toContain('"media_type":"application/pdf"');
        break;
      case 'openai':
        expect(sent).toContain(`"image_url":"data:image/png;base64,${base64}"`);
        expect(sent).toContain('"filename":"report.pdf","file_data":"data:application/pdf;base64,');
        break;
      case 'gemini':
        expect(sent).toContain(`{"inlineData":{"mimeType":"image/png","data":"${base64}"}}`);
        expect(sent).toContain('"mimeType":"application/pdf"');
        break;
      case 'compatible':
        expect(sent).toContain(`{"type":"image_url","image_url":{"url":"data:image/png;base64,${base64}"}}`);
        expect(sent).toContain('Quarterly numbers');
        break;
      case 'ollama':
        // The mock says this model has no eyes, so it is told that there was a picture.
        expect(sent).not.toContain(base64);
        expect(sent).toContain('you can’t see it');
        expect(sent).toContain('Quarterly numbers');
        expect((await me.settled(chat.id, 2))[1]!.meta.notice).toMatch(/can’t see pictures/);
        break;
    }
  });

  it('tries again without the picture when a model refuses it', async () => {
    const world = await startWorld();
    const { me, ai } = world;
    ai.respond = ({ body }) =>
      JSON.stringify(body).includes('image_url')
        ? { status: 404, error: { error: { message: 'No endpoints found that support image input' } } }
        : { steps: [{ text: 'I only got words' }] };
    const provider = await me.addProvider(ai, 'compatible');
    const { chat } = await me.addBot(provider, 'maker/chat-model');
    const file = await upload(world, 'cat.png', PNG);
    await me.send(chat.id, '', { attachmentIds: [file.id] });
    const [, answer] = await me.settled(chat.id, 2);
    expect(answer).toMatchObject({ status: 'done', text: 'I only got words' });
    expect(answer!.meta.notice).toMatch(/couldn’t open the attached file/);
  });
});

describe('long chats', () => {
  it('leaves out the oldest part when the model can’t read it all', async () => {
    const { me, ai } = await startWorld();
    ai.respond = ({ body }) => {
      const size = JSON.stringify(body.messages).length;
      return size > 6000
        ? { status: 400, error: { error: { message: "This model's maximum context length is 1000 tokens." } } }
        : { steps: [{ text: 'ok' }] };
    };
    const provider = await me.addProvider(ai, 'compatible');
    const { chat } = await me.addBot(provider, 'maker/chat-model');
    for (let i = 1; i <= 6; i++) {
      await me.send(chat.id, `Message ${i} ${'word '.repeat(300)}`);
      const messages = await me.settled(chat.id, i * 2);
      expect(messages.at(-1)).toMatchObject({ status: 'done', text: 'ok' });
    }
    const sent = JSON.stringify(ai.last.body.messages);
    expect(sent).toContain('Message 6');
    expect(sent).not.toContain('Message 1 ');
    expect(sent).toContain('left out because it became long');

    await me.send(chat.id, 'x'.repeat(9000));
    const last = (await me.settled(chat.id, 14)).at(-1)!;
    expect(last.error).toMatchObject({ code: 'context_length', message: 'Your message, with its files, is longer than this model can read.' });
  });

  it('respects the limit you set for a contact', async () => {
    const { me, ai } = await startWorld();
    const provider = await me.addProvider(ai, 'ollama');
    const { chat } = await me.addBot(provider, 'tinyllama:latest', { contextLimit: 2000 });
    for (let i = 1; i <= 5; i++) {
      await me.send(chat.id, `Message ${i} ${'word '.repeat(250)}`);
      await me.settled(chat.id, i * 2);
    }
    expect(ai.last.body.options).toEqual({ num_ctx: 2000 });
    const sent = JSON.stringify(ai.last.body.messages);
    expect(sent).toContain('Message 5');
    expect(sent).not.toContain('Message 1 ');
  });
});
