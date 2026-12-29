import type { KeyboardEvent } from 'react';
import { matchesChord } from './shortcut-keys';

export function submitFormWithKeyboard(event: KeyboardEvent<HTMLFormElement>, dangerous = false) {
  if (event.defaultPrevented || event.key !== 'Enter' || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
  const plain = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
  if (dangerous) {
    const button = event.target instanceof HTMLButtonElement ? event.target : null;
    if (button && plain && !event.repeat) return;
    if (plain && event.target instanceof HTMLTextAreaElement) return;
    event.preventDefault();
    return;
  }
  if (!matchesChord(event, { key: 'Enter', meta: true })) return;
  event.preventDefault();
  if (event.repeat) return;
  const button = event.currentTarget.querySelector<HTMLButtonElement>('button[type="submit"]');
  if (button && !button.disabled) event.currentTarget.requestSubmit(button);
}
