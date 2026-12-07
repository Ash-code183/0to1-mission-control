import { describe, it, expect, vi, afterEach } from 'vitest';
import { GrammyError } from 'grammy';
import { GrammyPort, plainText } from '../src/telegram/grammy-port.js';
import { splitMessage } from '../src/format.js';

afterEach(() => { vi.useRealTimers(); });

const apiError = (code: number, description: string, parameters?: { retry_after: number }) => new GrammyError(
  description,
  { ok: false, error_code: code, description, ...(parameters ? { parameters } : {}) } as any,
  'sendMessage', {});
const rateLimited = (retryAfter: number) => apiError(429, 'Too Many Requests', { retry_after: retryAfter });
const notModified = () => apiError(400, 'Bad Request: message is not modified');
const parseError = () => apiError(400, "Bad Request: can't parse entities: Unsupported start tag");

function fakeApi(impl: Partial<Record<'sendMessage' | 'editMessageText', (...a: any[]) => any>> = {}) {
  let next = 100;
  return {
    sendMessage: vi.fn(impl.sendMessage ?? (async () => ({ message_id: ++next }))),
    editMessageText: vi.fn(impl.editMessageText ?? (async () => true)),
  };
}

describe('GrammyPort.send', () => {
  it('splits long text into multiple HTML sendMessage calls and returns the last id', async () => {
    const api = fakeApi();
    const port = new GrammyPort(api as any);
    const text = Array(2000).fill('line of text').join('\n');
    expect(splitMessage(text).length).toBeGreaterThan(1);
    const id = await port.send(7, text, { threadId: 5 });
    expect(api.sendMessage.mock.calls.length).toBe(splitMessage(text).length);
    for (const [chat, , opts] of api.sendMessage.mock.calls) {
      expect(chat).toBe(7);
      expect(opts.parse_mode).toBe('HTML');
      expect(opts.message_thread_id).toBe(5);
    }
    expect(id).toBe(100 + api.sendMessage.mock.calls.length);
  });

  it('attaches buttons only to the last part and reply_to only to the first', async () => {
    const api = fakeApi();
    const port = new GrammyPort(api as any);
    const text = Array(2000).fill('line of text').join('\n');
    await port.send(7, text, { buttons: [[{ text: 'Go', data: 'go' }]], replyTo: 42 });
    const calls = api.sendMessage.mock.calls;
    expect(calls.length).toBeGreaterThan(1);
    calls.forEach(([, , opts], i) => {
      if (i === calls.length - 1) expect(opts.reply_markup).toBeDefined();
      else expect(opts.reply_markup).toBeUndefined();
      if (i === 0) expect(opts.reply_parameters).toEqual({ message_id: 42 });
      else expect(opts.reply_parameters).toBeUndefined();
    });
  });

  it('keeps buttons on the last non-blank part when trailing parts are blank', async () => {
    const api = fakeApi();
    const port = new GrammyPort(api as any);
    await port.send(7, 'hello\n' + ' '.repeat(4096) + '\n' + ' '.repeat(4096), { buttons: [[{ text: 'Go', data: 'go' }]] });
    const calls = api.sendMessage.mock.calls;
    expect(calls.length).toBe(1);
    expect(calls[0][2].reply_markup).toBeDefined();
  });

  it('skips blank and whitespace-only parts', async () => {
    const api = fakeApi();
    const port = new GrammyPort(api as any);
    const big = ' '.repeat(4096) + '\n' + ' '.repeat(4096) + '\n' + 'hello';
    await port.send(7, big);
    const sent = api.sendMessage.mock.calls.map(c => c[1]);
    expect(sent).toEqual(['hello']);
  });

  it('retries once on 429 using retry_after and then succeeds', async () => {
    vi.useFakeTimers();
    const api = fakeApi({
      sendMessage: vi.fn()
        .mockRejectedValueOnce(rateLimited(0))
        .mockResolvedValueOnce({ message_id: 55 }),
    });
    const port = new GrammyPort(api as any);
    const p = port.send(7, 'hi');
    await vi.runAllTimersAsync();
    await expect(p).resolves.toBe(55);
    expect(api.sendMessage).toHaveBeenCalledTimes(2);
  });

  it('gives up after 429 exhaustion (6 attempts) and rethrows the GrammyError', async () => {
    vi.useFakeTimers();
    const api = fakeApi({ sendMessage: vi.fn().mockRejectedValue(rateLimited(0)) });
    const port = new GrammyPort(api as any);
    const p = port.send(7, 'hi');
    const assertion = expect(p).rejects.toBeInstanceOf(GrammyError);
    await vi.runAllTimersAsync();
    await assertion;
    expect(api.sendMessage).toHaveBeenCalledTimes(6);
  });

  it('rethrows non-429 errors without retrying', async () => {
    const api = fakeApi({ sendMessage: vi.fn().mockRejectedValue(apiError(400, 'Bad Request: chat not found')) });
    const port = new GrammyPort(api as any);
    await expect(port.send(7, 'hi')).rejects.toThrow('chat not found');
    expect(api.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('falls back to plain text (tags stripped, entities unescaped, no parse_mode) on a parse error', async () => {
    const api = fakeApi({
      sendMessage: vi.fn()
        .mockRejectedValueOnce(parseError())
        .mockResolvedValueOnce({ message_id: 77 }),
    });
    const port = new GrammyPort(api as any);
    const id = await port.send(7, '<b>bold</b> &lt;tag&gt; &amp; x');
    expect(id).toBe(77);
    expect(api.sendMessage).toHaveBeenCalledTimes(2);
    const [, text2, opts2] = api.sendMessage.mock.calls[1];
    expect(text2).toBe('bold <tag> & x');
    expect(opts2.parse_mode).toBeUndefined();
  });
});

describe('GrammyPort.edit', () => {
  it('treats "message is not modified" as success', async () => {
    const api = fakeApi({ editMessageText: vi.fn().mockRejectedValue(notModified()) });
    const port = new GrammyPort(api as any);
    await expect(port.edit(7, 9, 'same')).resolves.toBeUndefined();
    expect(api.editMessageText).toHaveBeenCalledTimes(1);
  });

  it('falls back to plain text on a parse error', async () => {
    const api = fakeApi({
      editMessageText: vi.fn()
        .mockRejectedValueOnce(parseError())
        .mockResolvedValueOnce(true),
    });
    const port = new GrammyPort(api as any);
    await port.edit(7, 9, '<i>hi</i> &lt;x&gt;');
    expect(api.editMessageText).toHaveBeenCalledTimes(2);
    const [, , text2, opts2] = api.editMessageText.mock.calls[1];
    expect(text2).toBe('hi <x>');
    expect(opts2.parse_mode).toBeUndefined();
  });

  it('rethrows non-parse 400 errors without fallback', async () => {
    const api = fakeApi({ editMessageText: vi.fn().mockRejectedValue(apiError(400, 'Bad Request: message to edit not found')) });
    const port = new GrammyPort(api as any);
    await expect(port.edit(7, 9, 'x')).rejects.toThrow('not found');
    expect(api.editMessageText).toHaveBeenCalledTimes(1);
  });
});

describe('plainText', () => {
  it('strips tags and unescapes &lt; &gt; &amp;', () => {
    expect(plainText('<a href="x">l</a> &amp;lt; &lt;')).toBe('l &lt; <');
  });
});

describe('GrammyPort.pin', () => {
  it('pins silently', async () => {
    const api = { pinChatMessage: vi.fn(async () => true) };
    await new GrammyPort(api as any).pin(7, 9);
    expect(api.pinChatMessage).toHaveBeenCalledWith(7, 9, { disable_notification: true });
  });
  it('reports and swallows errors', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const api = { pinChatMessage: vi.fn().mockRejectedValue(apiError(400, 'Bad Request: not enough rights')) };
    await expect(new GrammyPort(api as any).pin(7, 9)).resolves.toBeUndefined();
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });
});

describe('GrammyPort logging', () => {
  it('logs a redacted message string, never the raw error object', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const e = new Error('fetch https://api.telegram.org/bot1234567890:AAFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE00/unpinChatMessage failed');
    const api = { pinChatMessage: vi.fn().mockRejectedValue(e), unpinChatMessage: vi.fn().mockRejectedValue(e) };
    const p = new GrammyPort(api as any);
    await p.pin(7, 9); await p.unpin(7, 9);
    expect(err).toHaveBeenCalledTimes(2);
    for (const call of err.mock.calls) {
      expect(call).toHaveLength(1);
      expect(typeof call[0]).toBe('string');
      expect(call[0]).not.toContain('AAFAKE');
      expect(call[0]).toContain('[redacted]');
    }
    err.mockRestore();
  });
});
