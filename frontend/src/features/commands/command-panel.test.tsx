import type { DragEvent, ReactElement } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { setTerminalDrag } from '../../shared/terminal-drag';
import { CommandPanel } from './command-panel';

const hooks = vi.hoisted(() => ({ refs: [] as unknown[], states: [] as unknown[] }));

vi.mock('react', async importOriginal => ({
  ...await importOriginal<typeof import('react')>(),
  useId: () => 'command-heading',
  useRef: () => ({ current: hooks.refs.shift() }),
  useState: () => [hooks.states.shift(), vi.fn()],
  useCallback: (callback: unknown) => callback,
  useLayoutEffect: vi.fn(),
}));

vi.mock('@xterm/xterm', () => ({ Terminal: vi.fn() }));
vi.mock('../../shared/project-scope', () => ({ useProjectActive: () => true, useProjectScope: () => null }));
vi.mock('../../theme/runtime', () => ({ useTheme: () => ({ resolved: 'light' }) }));

beforeEach(() => {
  hooks.refs = [];
  hooks.states = [];
});

function render(open = true, state = 'running', shellName = 'zsh') {
  const shell = { id: 'shell', name: shellName, path: `/bin/${shellName}` };
  const terminal = { paste: vi.fn(), focus: vi.fn() };
  hooks.refs = [null, { terminal }, shell];
  hooks.states = [shell, [shell], false, undefined, { kind: state }, false];
  const panel = CommandPanel({ open });
  const target = (panel.props.children as ReactElement[])[1];
  return { terminal, props: target.props as {
    onDragOverCapture(event: DragEvent): void;
    onDropCapture(event: DragEvent): void;
    onDrop?: unknown;
  } };
}

function drag(text?: string, internal = true) {
  const data = new Map<string, string>();
  const dataTransfer = {
    get types() { return [...data.keys()]; },
    setData(type: string, value: string) { data.set(type, value); },
    getData(type: string) { return data.get(type) ?? ''; },
    dropEffect: 'none',
  } as unknown as DataTransfer;
  if (text !== undefined) {
    if (internal) setTerminalDrag(dataTransfer, { kind: 'text', text });
    else dataTransfer.setData('text/plain', text);
  }
  return { dataTransfer, preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as DragEvent;
}

it('accepts dragover in capture phase before terminal descendants handle it', () => {
  const { props } = render();
  const event = drag('/repo/file');
  props.onDragOverCapture(event);
  expect(event.preventDefault).toHaveBeenCalledOnce();
  expect(event.stopPropagation).toHaveBeenCalledOnce();
  expect(event.dataTransfer.dropEffect).toBe('copy');
  expect(props.onDrop).toBeUndefined();
});

it.each([true, false])('pastes exactly one quoted argument without Enter for internal=%s', internal => {
  const { props, terminal } = render();
  const event = drag('/repo/my file', internal);
  props.onDropCapture(event);
  expect(event.preventDefault).toHaveBeenCalledOnce();
  expect(event.stopPropagation).toHaveBeenCalledOnce();
  expect(terminal.paste.mock.calls).toEqual([["'/repo/my file'"]]);
  expect(terminal.focus).toHaveBeenCalledOnce();
});

it('uses the selected shell quoting rules and strips terminal controls', () => {
  const { props, terminal } = render(true, 'running', 'fish');
  props.onDropCapture(drag("it's a file\n\u001b"));
  expect(terminal.paste.mock.calls).toEqual([["'it\\'s a file '"]]);
});

it.each(['idle', 'starting', 'exited', 'error'])('consumes recognized drops without pasting into a %s session', state => {
  const { props, terminal } = render(true, state);
  const event = drag('feature/name');
  props.onDropCapture(event);
  expect(event.preventDefault).toHaveBeenCalledOnce();
  expect(terminal.paste).not.toHaveBeenCalled();
});

it('ignores unrelated drag formats and drops while closed', () => {
  const running = render();
  const unknown = drag();
  running.props.onDragOverCapture(unknown);
  running.props.onDropCapture(unknown);
  expect(unknown.preventDefault).not.toHaveBeenCalled();
  expect(running.terminal.paste).not.toHaveBeenCalled();
  const closed = render(false);
  const event = drag('feature/name');
  closed.props.onDragOverCapture(event);
  closed.props.onDropCapture(event);
  expect(event.preventDefault).not.toHaveBeenCalled();
  expect(closed.terminal.paste).not.toHaveBeenCalled();
});

it('consumes malformed internal drops without throwing or pasting', () => {
  const { props, terminal } = render();
  const event = drag('path');
  event.dataTransfer.setData('application/x-gittrace-terminal-text', '{broken');
  expect(() => props.onDropCapture(event)).not.toThrow();
  expect(event.preventDefault).toHaveBeenCalledOnce();
  expect(terminal.paste).not.toHaveBeenCalled();
});
