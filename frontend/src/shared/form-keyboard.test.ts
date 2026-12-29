import { afterEach, describe, expect, it, vi } from 'vitest';
import type { KeyboardEvent } from 'react';
import { submitFormWithKeyboard } from './form-keyboard';

class Button { constructor(public type = 'button', public disabled = false) {} }
class TextArea {}

function event(target: unknown, extra: Record<string, unknown> = {}) {
  vi.stubGlobal('HTMLButtonElement', Button);
  vi.stubGlobal('HTMLTextAreaElement', TextArea);
  const confirm = new Button('submit');
  return { key: 'Enter', target, defaultPrevented: false, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, repeat: false,
    nativeEvent: { isComposing: false, keyCode: 13 }, preventDefault: vi.fn(),
    currentTarget: { querySelector: () => confirm, requestSubmit: vi.fn() }, ...extra } as unknown as KeyboardEvent<HTMLFormElement>;
}

afterEach(() => vi.unstubAllGlobals());

describe('form keyboard activation', () => {
  it.each(['button', 'submit'])('allows explicit plain activation of a dangerous-form %s button', type => {
    const key = event(new Button(type));
    submitFormWithKeyboard(key, true);
    expect(key.preventDefault).not.toHaveBeenCalled();
  });
  it('blocks implicit dangerous submission from an input or modified confirmation', () => {
    for (const key of [event({}), event(new Button('submit'), { metaKey: true }), event(new Button('submit'), { repeat: true })]) {
      submitFormWithKeyboard(key, true);
      expect(key.preventDefault).toHaveBeenCalledOnce();
      expect(key.currentTarget.requestSubmit).not.toHaveBeenCalled();
    }
  });
  it('keeps ordinary textarea newlines and ignores input-method confirmation', () => {
    const newline = event(new TextArea());
    submitFormWithKeyboard(newline, true);
    expect(newline.preventDefault).not.toHaveBeenCalled();
    const composing = event({}, { metaKey: true, nativeEvent: { isComposing: true, keyCode: 229 } });
    submitFormWithKeyboard(composing);
    expect(composing.currentTarget.requestSubmit).not.toHaveBeenCalled();
  });
  it('submits an ordinary form only for exact Command Enter', () => {
    const key = event({}, { metaKey: true });
    submitFormWithKeyboard(key);
    expect(key.currentTarget.requestSubmit).toHaveBeenCalledOnce();
    const modified = event({}, { metaKey: true, shiftKey: true });
    submitFormWithKeyboard(modified);
    expect(modified.currentTarget.requestSubmit).not.toHaveBeenCalled();
  });
});
