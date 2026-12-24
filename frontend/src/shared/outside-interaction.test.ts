import { describe, expect, it } from 'vitest';
import { registerFloatingPanel, withinFloatingBoundary } from './outside-interaction';

function element(parent?: HTMLElement): HTMLElement {
  const node = { parentElement: parent, contains(target: Node | null): boolean {
    for (let current = target as HTMLElement | null; current; current = current.parentElement) {
      if (current === node as unknown) return true;
    }
    return false;
  } };
  return node as HTMLElement;
}

describe('floating interaction boundaries', () => {
  it('treats related portal panels as inside their parent and cleans up registrations', () => {
    const parent = element();
    const trigger = element(parent);
    const child = element();
    const item = element(child);
    const unregister = registerFloatingPanel(child, trigger);
    expect(withinFloatingBoundary(item, [parent])).toBe(true);
    expect(withinFloatingBoundary(trigger, [child])).toBe(false);
    expect(withinFloatingBoundary(element(), [parent])).toBe(false);
    unregister();
    expect(withinFloatingBoundary(item, [parent])).toBe(false);
  });

  it('tracks multiple nested portals without treating unrelated panels as inside', () => {
    const root = element();
    const first = element();
    const second = element();
    const releaseFirst = registerFloatingPanel(first, element(root));
    const releaseSecond = registerFloatingPanel(second, element(first));
    expect(withinFloatingBoundary(element(second), [root])).toBe(true);
    expect(withinFloatingBoundary(root, [second])).toBe(false);
    releaseSecond(); releaseFirst();
  });
});
