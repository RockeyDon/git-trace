import type { KeyboardEvent as ReactKeyboardEvent } from 'react';

export function focusAdjacentAfter(source: HTMLElement | null, backward = false) {
  if (!source) return;
  const selector = 'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex="0"]';
  const owner = source.closest('[data-keyboard-overlay="true"]');
  const scope = source.closest('dialog[open]') ?? owner ?? document;
  const all = Array.from(scope.querySelectorAll<HTMLElement>(selector)).filter(element => {
    if (!element.isConnected || !element.getClientRects().length || element.closest('[inert], [hidden]')) return false;
    if (element.getAttribute('aria-disabled') === 'true' || element.tabIndex < 0 && element !== source) return false;
    return element.closest('[data-keyboard-overlay="true"]') === owner;
  });
  const index = all.indexOf(source);
  if (index < 0) { source.focus({ preventScroll: true }); return; }
  const next = all[index + (backward ? -1 : 1)] ?? (scope !== document ? backward ? all.at(-1) : all[0] : source);
  next?.focus({ preventScroll: true });
}

export function isPlainActivation(event: ReactKeyboardEvent<HTMLElement>) {
  return !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey
    && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229 && !event.repeat && (event.key === 'Enter' || event.key === ' ');
}
