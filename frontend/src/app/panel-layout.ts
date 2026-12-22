export type PanelId = 'status' | 'history' | 'commands';
export type PanelWeights = Record<PanelId, number>;
export const panelMinimum = 280;
export const dividerWidth = 7;

export function panelWidths(visible: readonly PanelId[], available: number, weights: PanelWeights): PanelWeights {
  const widths: PanelWeights = { status: 0, history: 0, commands: 0 };
  let remaining = Math.max(visible.length * panelMinimum, available);
  let pending = [...visible];
  while (pending.length) {
    const total = pending.reduce((sum, id) => sum + weights[id], 0);
    const constrained = pending.filter(id => remaining * weights[id] / total < panelMinimum);
    if (!constrained.length) {
      for (const id of pending) widths[id] = remaining * weights[id] / total;
      break;
    }
    for (const id of constrained) { widths[id] = panelMinimum; remaining -= panelMinimum; }
    pending = pending.filter(id => !constrained.includes(id));
  }
  return widths;
}
