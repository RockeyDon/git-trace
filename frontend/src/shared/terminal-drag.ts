export type TerminalDrag = { kind: 'text'; text: string };
const mime = 'application/x-gittrace-terminal-text';

export function setTerminalDrag(transfer: DataTransfer, value: TerminalDrag) {
  transfer.effectAllowed = 'copy';
  transfer.setData(mime, JSON.stringify(value));
  transfer.setData('text/plain', value.text);
}

export function hasTerminalDrag(transfer: DataTransfer) {
  const types = Array.from(transfer.types);
  return types.includes(mime) || (!types.includes('Files') && types.includes('text/plain'));
}

export function readTerminalDrag(transfer: DataTransfer): string | null {
  if (!hasTerminalDrag(transfer)) return null;
  const raw = transfer.getData(mime);
  if (!raw && !Array.from(transfer.types).includes(mime)) return transfer.getData('text/plain') || null;
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || !value || !('kind' in value) || value.kind !== 'text' || !('text' in value) || typeof value.text !== 'string') return null;
    return value.text;
  } catch {
    return null;
  }
}

export function quoteTerminalText(value: string, shellName: string) {
  const text = value.replace(/[\u0000-\u001f\u007f-\u009f]/g, char => char === '\n' || char === '\r' || char === '\t' ? ' ' : '');
  if (/^[a-zA-Z0-9_./:@%+=,-]+$/.test(text)) return text;
  return shellName === 'fish'
    ? `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
    : `'${text.replace(/'/g, "'\\''")}'`;
}
