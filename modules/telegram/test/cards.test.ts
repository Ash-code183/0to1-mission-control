import { describe, it, expect, vi, afterEach } from 'vitest';
import { CardEditor } from '../src/telegram/cards.js';

afterEach(() => { vi.useRealTimers(); });

describe('CardEditor', () => {
  it('coalesces edits to one per interval and keeps the latest', async () => {
    vi.useFakeTimers(); const edit = vi.fn(async () => {}); const ed = new CardEditor({ edit } as any, 3000);
    ed.update('k', 1, 9, 'a'); ed.update('k', 1, 9, 'b'); ed.update('k', 1, 9, 'c');
    await vi.advanceTimersByTimeAsync(0); expect(edit).toHaveBeenCalledTimes(1); expect(edit).toHaveBeenLastCalledWith(1, 9, 'a', undefined);
    await vi.advanceTimersByTimeAsync(3000); expect(edit).toHaveBeenCalledTimes(2); expect(edit).toHaveBeenLastCalledWith(1, 9, 'c', undefined);
    await vi.advanceTimersByTimeAsync(9000); expect(edit).toHaveBeenCalledTimes(2); ed.stop();
  });

  it('dedups identical content after a successful edit', async () => {
    vi.useFakeTimers(); const edit = vi.fn(async () => {}); const ed = new CardEditor({ edit } as any, 3000);
    ed.update('k', 1, 9, 'same'); await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(3000);
    ed.update('k', 1, 9, 'same'); await vi.advanceTimersByTimeAsync(3000);
    expect(edit).toHaveBeenCalledTimes(1); ed.stop();
  });

  it('serializes edits per key: no overlapping edit while one is in flight, latest content lands last', async () => {
    vi.useFakeTimers();
    let resolveFirst!: () => void;
    const edit = vi.fn()
      .mockImplementationOnce(() => new Promise<void>(r => { resolveFirst = r; }))
      .mockResolvedValue(undefined);
    const ed = new CardEditor({ edit } as any, 3000);
    ed.update('k', 1, 9, 'a');            // leading edge, slow
    ed.update('k', 1, 9, 'b');
    ed.update('k', 1, 9, 'c');
    await vi.advanceTimersByTimeAsync(10000);
    expect(edit).toHaveBeenCalledTimes(1); // still in flight, nothing parallel
    resolveFirst(); await vi.advanceTimersByTimeAsync(0);
    expect(edit).toHaveBeenCalledTimes(1); // stamped at completion, next edit waits one interval
    await vi.advanceTimersByTimeAsync(3000);
    expect(edit).toHaveBeenCalledTimes(2);
    expect(edit).toHaveBeenLastCalledWith(1, 9, 'c', undefined);
    ed.stop();
  });

  it('retries a failed edit on the next interval and reports the error', async () => {
    vi.useFakeTimers();
    const onError = vi.fn();
    const edit = vi.fn().mockRejectedValueOnce(new Error('network down')).mockResolvedValue(undefined);
    const ed = new CardEditor({ edit } as any, 3000, Date.now, onError);
    ed.update('k', 1, 9, 'a'); await vi.advanceTimersByTimeAsync(0);
    expect(onError).toHaveBeenCalledWith('k', expect.any(Error));
    await vi.advanceTimersByTimeAsync(3000);
    expect(edit).toHaveBeenCalledTimes(2); expect(edit).toHaveBeenLastCalledWith(1, 9, 'a', undefined);
    ed.stop();
  });

  it('gives up after 3 consecutive failures, and a later update starts fresh', async () => {
    vi.useFakeTimers();
    const onError = vi.fn();
    const edit = vi.fn().mockRejectedValue(new Error('400 bad'));
    const ed = new CardEditor({ edit } as any, 3000, Date.now, onError);
    ed.update('k', 1, 9, 'a'); await vi.advanceTimersByTimeAsync(60000);
    expect(edit).toHaveBeenCalledTimes(3); expect(onError).toHaveBeenCalledTimes(3);
    edit.mockResolvedValue(undefined);
    ed.update('k', 1, 9, 'b'); await vi.advanceTimersByTimeAsync(0);
    expect(edit).toHaveBeenCalledTimes(4); expect(edit).toHaveBeenLastCalledWith(1, 9, 'b', undefined);
    ed.stop();
  });

  it('stop() cancels pending timers and makes later updates no-ops', async () => {
    vi.useFakeTimers(); const edit = vi.fn(async () => {}); const ed = new CardEditor({ edit } as any, 3000);
    ed.update('k', 1, 9, 'a'); await vi.advanceTimersByTimeAsync(0);
    ed.update('k', 1, 9, 'b');                       // scheduled, not yet sent
    ed.stop();
    await vi.advanceTimersByTimeAsync(10000);
    expect(edit).toHaveBeenCalledTimes(1);
    ed.update('k', 1, 9, 'c'); await vi.advanceTimersByTimeAsync(10000);
    expect(edit).toHaveBeenCalledTimes(1);
  });
});

describe('CardEditor dynamic interval (edit budget)', () => {
  it('re-reads a function interval on every schedule', async () => {
    vi.useFakeTimers(); const edit = vi.fn(async () => {}); let iv = 3000;
    const ed = new CardEditor({ edit } as any, () => iv);
    ed.update('k', 1, 9, 'a'); await vi.advanceTimersByTimeAsync(0); expect(edit).toHaveBeenCalledTimes(1);
    iv = 9000; // three sessions running
    ed.update('k', 1, 9, 'b');
    await vi.advanceTimersByTimeAsync(8000); expect(edit).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000); expect(edit).toHaveBeenCalledTimes(2);
    ed.stop();
  });
});
