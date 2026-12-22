import { expect, it, vi } from 'vitest';
import { startFocusedPolling } from './focus-poll';

it('refreshes only while focused, with a single interval, and cancels on close', () => {
  vi.useFakeTimers();
  try {
    const target = new EventTarget();
    let focused = true;
    const host = Object.assign(target, {
      document: { hasFocus: () => focused }, setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval,
    }) as unknown as Window;
    const refresh = vi.fn();
    const cleanup = startFocusedPolling(host, refresh);
    target.dispatchEvent(new Event('focus'));
    vi.advanceTimersByTime(1999);
    expect(refresh).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    focused = false;
    target.dispatchEvent(new Event('blur'));
    vi.advanceTimersByTime(8000);
    expect(refresh).toHaveBeenCalledTimes(1);
    focused = true;
    target.dispatchEvent(new Event('focus'));
    vi.advanceTimersByTime(4000);
    expect(refresh).toHaveBeenCalledTimes(3);
    cleanup();
    target.dispatchEvent(new Event('focus'));
    vi.advanceTimersByTime(4000);
    expect(refresh).toHaveBeenCalledTimes(3);
  } finally { vi.useRealTimers(); }
});
