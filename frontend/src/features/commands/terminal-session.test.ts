import { expect, it, vi } from 'vitest';
import { createTerminalSession, type TerminalEvent, type TerminalSize } from './terminal-session';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

const initialSize = { cols: 80, rows: 24 };
const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));

function setup() {
  const channels: { emit(event: TerminalEvent): void; opened: ReturnType<typeof deferred<{ sessionId: string }>> }[] = [];
  const transport = {
    open: vi.fn((_shellId: string, _size: TerminalSize, emit: (event: TerminalEvent) => void) => {
      const opened = deferred<{ sessionId: string }>();
      channels.push({ emit, opened });
      return opened.promise;
    }),
    close: vi.fn(() => Promise.resolve()),
    resize: vi.fn((_id: string, _size: TerminalSize) => Promise.resolve()),
    write: vi.fn((_id: string, _data: string) => Promise.resolve()),
    acknowledge: vi.fn(() => Promise.resolve()),
  };
  const display = {
    write: vi.fn((_data: Uint8Array) => Promise.resolve()), reset: vi.fn(), onState: vi.fn(), onInputFull: vi.fn(),
  };
  const terminal = createTerminalSession(transport, display, initialSize);
  return { terminal, display, transport, channels };
}

it('renders early output, then acknowledges in order only after xterm consumes it', async () => {
  const { terminal, display, transport, channels } = setup();
  const consumed = deferred<void>();
  const acknowledged = deferred<void>();
  display.write.mockReturnValueOnce(consumed.promise);
  transport.acknowledge.mockReturnValueOnce(acknowledged.promise);
  terminal.start('zsh');
  await tick();
  const { emit, opened } = channels[0];
  emit({ type: 'output', sessionId: 'one', data: [65], sequence: 1 });
  emit({ type: 'output', sessionId: 'one', data: [66], sequence: 2 });
  expect(display.write.mock.calls).toEqual([[Uint8Array.of(65)]]);
  expect(transport.acknowledge).not.toHaveBeenCalled();
  consumed.resolve();
  await tick();
  expect(transport.acknowledge.mock.calls).toEqual([['one', 1]]);
  expect(display.write).toHaveBeenCalledTimes(1);
  acknowledged.resolve();
  await tick();
  expect(display.write.mock.calls).toEqual([[Uint8Array.of(65)], [Uint8Array.of(66)]]);
  expect(transport.acknowledge.mock.calls).toEqual([['one', 1], ['one', 2]]);
  emit({ type: 'exit', sessionId: 'one', code: 7 });
  opened.resolve({ sessionId: 'one' });
  await tick();
  expect(display.onState).toHaveBeenLastCalledWith({ kind: 'exited', code: 7 });
  expect(transport.close.mock.calls).toEqual([['one']]);
  expect(display.reset).toHaveBeenCalledTimes(1);
});

it('releases an exited backend session while keeping its screen and allows a fresh shell', async () => {
  const { terminal, display, transport, channels } = setup();
  terminal.start('zsh');
  await tick();
  channels[0].opened.resolve({ sessionId: 'one' });
  await tick();
  channels[0].emit({ type: 'exit', sessionId: 'one', code: 0 });
  await tick();
  expect(transport.close.mock.calls).toEqual([['one']]);
  expect(display.reset).toHaveBeenCalledTimes(1);
  expect(display.onState).toHaveBeenLastCalledWith({ kind: 'exited', code: 0 });
  terminal.start('bash');
  await tick();
  channels[1].opened.resolve({ sessionId: 'two' });
  await tick();
  expect(transport.close.mock.calls).toEqual([['one']]);
  expect(display.onState).toHaveBeenLastCalledWith({ kind: 'running' });
  terminal.dispose();
  await tick();
  expect(transport.close.mock.calls).toEqual([['one'], ['two']]);
});

it('closes after the first ACK fails during startup and ignores subsequent terminal events', async () => {
  const { terminal, display, transport, channels } = setup();
  transport.acknowledge.mockRejectedValueOnce(new Error('ack failed'));
  terminal.start('zsh');
  await tick();
  const { emit, opened } = channels[0];
  emit({ type: 'output', sessionId: 'one', data: [65], sequence: 1 });
  emit({ type: 'output', sessionId: 'one', data: [66], sequence: 2 });
  await tick();
  expect(display.onState).toHaveBeenLastCalledWith({ kind: 'error', message: 'ack failed' });
  expect(transport.close).not.toHaveBeenCalled();
  emit({ type: 'output', sessionId: 'one', data: [67], sequence: 3 });
  emit({ type: 'exit', sessionId: 'one', code: 0 });
  opened.resolve({ sessionId: 'one' });
  await tick();
  expect(transport.close.mock.calls).toEqual([['one']]);
  expect(display.write.mock.calls).toEqual([[Uint8Array.of(65)]]);
  expect(transport.acknowledge.mock.calls).toEqual([['one', 1]]);
  expect(display.onState).toHaveBeenLastCalledWith({ kind: 'error', message: 'ack failed' });
  expect(transport.open).toHaveBeenCalledTimes(1);
});

it.each(['display', 'write', 'resize'] as const)('closes a running terminal after a fatal %s error', async operation => {
  const { terminal, display, transport, channels } = setup();
  terminal.start('zsh');
  await tick();
  const { emit, opened } = channels[0];
  opened.resolve({ sessionId: 'one' });
  await tick();
  const failure = new Error(`${operation} failed`);
  if (operation === 'display') {
    display.write.mockRejectedValueOnce(failure);
    emit({ type: 'output', sessionId: 'one', data: [65], sequence: 1 });
  } else if (operation === 'write') {
    transport.write.mockRejectedValueOnce(failure);
    terminal.input('input');
  } else {
    transport.resize.mockRejectedValueOnce(failure);
    terminal.resize({ cols: 90, rows: 24 });
  }
  await tick();
  expect(transport.close.mock.calls).toEqual([['one']]);
  expect(display.onState).toHaveBeenLastCalledWith({ kind: 'error', message: failure.message });
});

it('waits for stale startup, close, and an in-flight paint before resetting for the latest shell', async () => {
  const { terminal, display, transport, channels } = setup();
  const painted = deferred<void>();
  const closed = deferred<void>();
  display.write.mockReturnValueOnce(painted.promise);
  transport.close.mockReturnValueOnce(closed.promise);
  terminal.start('zsh');
  await tick();
  channels[0].emit({ type: 'output', sessionId: 'old', data: [65], sequence: 1 });
  terminal.start('bash');
  terminal.start('fish');
  channels[0].emit({ type: 'output', sessionId: 'old', data: [66], sequence: 2 });
  channels[0].opened.resolve({ sessionId: 'old' });
  await tick();
  expect(transport.close.mock.calls).toEqual([['old']]);
  expect(transport.open).toHaveBeenCalledTimes(1);
  closed.resolve();
  await tick();
  expect(display.reset).toHaveBeenCalledTimes(1);
  painted.resolve();
  await tick();
  expect(display.reset).toHaveBeenCalledTimes(2);
  expect(transport.open.mock.calls.map(([shell]) => shell)).toEqual(['zsh', 'fish']);
  expect(display.write).toHaveBeenCalledTimes(1);
  expect(transport.acknowledge).not.toHaveBeenCalled();
});

it('closes a startup that resolves after disposal without updating the UI', async () => {
  const { terminal, display, transport, channels } = setup();
  terminal.start('zsh');
  await tick();
  terminal.dispose();
  channels[0].emit({ type: 'output', sessionId: 'late', data: [65], sequence: 1 });
  channels[0].opened.resolve({ sessionId: 'late' });
  await tick();
  expect(transport.close.mock.calls).toEqual([['late']]);
  expect(display.onState).toHaveBeenCalledTimes(1);
  expect(display.write).not.toHaveBeenCalled();
});

it('serializes chunks, keeps the Unicode pair intact, and coalesces queued resizes', async () => {
  const { terminal, display, transport, channels } = setup();
  const writing = deferred<void>();
  const resizing = deferred<void>();
  transport.write.mockReturnValueOnce(writing.promise);
  transport.resize.mockReturnValueOnce(resizing.promise);
  terminal.start('zsh');
  await tick();
  const prefix = '\x1b[200~' + 'a'.repeat(16383 - 6);
  const suffix = '😀\rsecond line\x1b[201~';
  terminal.input(prefix + suffix);
  expect(transport.write).not.toHaveBeenCalled();
  channels[0].opened.resolve({ sessionId: 'one' });
  await tick();
  terminal.input('next');
  terminal.input('x'.repeat(1024 * 1024));
  terminal.resize({ cols: 90, rows: 24 });
  terminal.resize({ cols: 100, rows: 24 });
  terminal.resize({ cols: 110, rows: 24 });
  expect(transport.write.mock.calls).toEqual([['one', prefix]]);
  expect(transport.resize.mock.calls).toEqual([['one', { cols: 90, rows: 24 }]]);
  expect(display.onInputFull).toHaveBeenCalledTimes(1);
  writing.resolve();
  resizing.resolve();
  await tick();
  expect(transport.write.mock.calls).toEqual([['one', prefix], ['one', suffix + 'next']]);
  expect(transport.resize.mock.calls).toEqual([['one', { cols: 90, rows: 24 }], ['one', { cols: 110, rows: 24 }]]);
});
