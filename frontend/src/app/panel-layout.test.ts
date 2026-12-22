import { describe, expect, it } from 'vitest';
import { panelWidths } from './panel-layout';

const weights = { status: 1, history: 1.2, commands: 1 };
describe('panel widths', () => {
  it('uses all available space and preserves the original two-pane ratio', () => {
    expect(panelWidths(['history'], 900, weights).history).toBe(900);
    const widths = panelWidths(['status', 'history'], 1100, weights);
    expect(widths.status).toBeCloseTo(500);
    expect(widths.history).toBeCloseTo(600);
  });
  it('gives three panes minimum widths in a narrow window', () => {
    expect(panelWidths(['status', 'history', 'commands'], 650, weights)).toEqual({ status: 280, history: 280, commands: 280 });
  });
  it('keeps a resized pair consistent without shrinking the third pane', () => {
    const widths = panelWidths(['status', 'history', 'commands'], 1100, { status: 100, history: 600, commands: 400 });
    expect(widths.status).toBe(280);
    expect(widths.history + widths.commands).toBe(820);
  });
});
