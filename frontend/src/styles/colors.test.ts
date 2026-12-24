import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('./colors.css', import.meta.url), 'utf8');
const blocks = [...source.matchAll(/:root(?:\[data-theme=['"]dark['"]\])?\s*\{([^}]+)\}/g)];
const tokens = blocks.map(block => Object.fromEntries([...block[1].matchAll(/--([\w-]+):\s*([^;]+);/g)]
  .map(([, name, value]) => [name, value.trim()])));

function luminance(hex: string) {
  const value = hex.slice(1);
  const rgb = value.length === 3 ? [...value].map(channel => parseInt(channel + channel, 16))
    : [0, 2, 4].map(start => parseInt(value.slice(start, start + 2), 16));
  const linear = rgb.map(channel => {
    const normalized = channel / 255;
    return normalized <= .04045 ? normalized / 12.92 : ((normalized + .055) / 1.055) ** 2.4;
  });
  return linear[0] * .2126 + linear[1] * .7152 + linear[2] * .0722;
}

function contrast(foreground: string, background: string) {
  const values = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (values[0] + .05) / (values[1] + .05);
}

describe('theme color tokens', () => {
  it('uses a darkening dialog backdrop independently of tooltip colors', () => {
    const dialogStyles = readFileSync(new URL('../features/repository-operations/operations.css', import.meta.url), 'utf8');
    expect(dialogStyles).toMatch(/\.operation-dialog::backdrop\s*\{\s*background:\s*var\(--dialog-backdrop\)/);
    for (const theme of tokens) {
      expect(theme['dialog-backdrop']).toHaveLength(9);
      expect(luminance(theme['dialog-backdrop'])).toBeLessThan(luminance(theme.canvas));
      expect(parseInt(theme['dialog-backdrop'].slice(7), 16)).toBeGreaterThan(0);
    }
  });

  it('defines the same complete token set for light and dark with valid CSS hex colors', () => {
    expect(tokens).toHaveLength(2);
    expect(Object.keys(tokens[1]).sort()).toEqual(Object.keys(tokens[0]).sort());
    for (const theme of tokens) {
      for (const value of Object.values(theme)) expect(value).toMatch(/^#(?:[\da-f]{3}|[\da-f]{6}|[\da-f]{8})$/i);
    }
    expect(blocks[0][1]).toContain('color-scheme: light;');
    expect(blocks[1][1]).toContain('color-scheme: dark;');
  });

  it('keeps readable text on semantic surfaces and both filled action buttons', () => {
    const pairs = [
      ['fg', 'canvas'], ['fg', 'sidebar'], ['fg', 'panel-header'], ['soft-text', 'canvas'], ['muted', 'canvas'],
      ['muted', 'panel-header'], ['blue', 'canvas'], ['selected-text', 'selected'], ['count-fg', 'count-bg'],
      ['tooltip-fg', 'tooltip-bg'], ['error-fg', 'error-bg'], ['color-on-accent', 'head-bg'], ['color-on-accent', 'error-fg'],
      ['ref-neutral-fg', 'ref-neutral-bg'], ['ref-branch-fg', 'ref-branch-bg'], ['ref-remote-fg', 'ref-remote-bg'], ['ref-tag-fg', 'ref-tag-bg'],
      ['status-added-fg', 'status-added-bg'], ['status-deleted-fg', 'status-deleted-bg'], ['status-modified-fg', 'status-modified-bg'],
      ['status-renamed-fg', 'status-renamed-bg'], ['worktree-modified-fg', 'worktree-modified-bg'],
      ['diff-added-fg', 'diff-added-bg'], ['diff-deleted-fg', 'diff-deleted-bg'], ['terminal-fg', 'terminal-bg'],
    ];
    for (const theme of tokens) {
      for (const [foreground, background] of pairs) {
        expect(contrast(theme[foreground], theme[background]), `${foreground} on ${background}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('keeps every graph lane and terminal ANSI color distinguishable on dark surfaces', () => {
    const dark = tokens[1];
    for (const [name, color] of Object.entries(dark)) {
      if (name.startsWith('graph-lane-')) expect(contrast(color, dark.canvas), name).toBeGreaterThanOrEqual(4.5);
      if (name.startsWith('terminal-ansi-')) expect(contrast(color, dark['terminal-bg']), name).toBeGreaterThanOrEqual(4.5);
    }
    expect(new Set(Array.from({ length: 8 }, (_, index) => dark[`graph-lane-${index + 1}`])).size).toBe(8);
  });
});
