import { expect, it } from 'vitest';
import { hasTerminalDrag, quoteTerminalText, readTerminalDrag, setTerminalDrag } from './terminal-drag';

function transfer(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    effectAllowed: 'uninitialized',
    get types() { return [...data.keys()]; },
    setData(type: string, value: string) { data.set(type, value); },
    getData(type: string) { return data.get(type) ?? ''; },
  } as unknown as DataTransfer;
}

const mime = 'application/x-gittrace-terminal-text';

it('provides both typed and plain text payloads and prefers the typed value', () => {
  const data = transfer();
  setTerminalDrag(data, { kind: 'text', text: '/repo/file name' });
  expect(data.effectAllowed).toBe('copy');
  expect(hasTerminalDrag(data)).toBe(true);
  expect(data.getData('text/plain')).toBe('/repo/file name');
  data.setData('text/plain', 'other');
  expect(readTerminalDrag(data)).toBe('/repo/file name');
});

it('recognizes protected payload types during dragover without reading their content', () => {
  const data = transfer({ [mime]: '' });
  expect(hasTerminalDrag(data)).toBe(true);
});

it('accepts a plain text fallback when the native webview omits the custom format', () => {
  const data = transfer({ 'text/plain': 'feature/name' });
  expect(hasTerminalDrag(data)).toBe(true);
  expect(readTerminalDrag(data)).toBe('feature/name');
});

it.each(['', '{broken', 'null', '[]', '"text"', '{"text":"path"}', '{"kind":"file","text":"path"}', '{"kind":"text","text":4}'])(
  'rejects malformed or unsupported internal payload %s without using its fallback', raw => {
    expect(readTerminalDrag(transfer({ [mime]: raw, 'text/plain': 'fallback' }))).toBe(null);
  },
);

it('ignores file, HTML and URI drops without a terminal text payload', () => {
  for (const data of [transfer({ Files: '', 'text/plain': 'file.txt' }), transfer({ 'text/html': '<b>text</b>' }), transfer({ 'text/uri-list': 'file:///path' })]) {
    expect(hasTerminalDrag(data)).toBe(false);
    expect(readTerminalDrag(data)).toBe(null);
  }
});

it('quotes shell names as one argument and never inserts a newline or terminal control', () => {
  expect(quoteTerminalText('feat/work', 'zsh')).toBe('feat/work');
  expect(quoteTerminalText("/path/it's a file", 'bash')).toBe("'/path/it'\\''s a file'");
  expect(quoteTerminalText("it's a file", 'fish')).toBe("'it\\'s a file'");
  expect(quoteTerminalText('abc\u001b[31m\nsecond', 'zsh')).not.toMatch(/[\u0000-\u001f]/);
});
