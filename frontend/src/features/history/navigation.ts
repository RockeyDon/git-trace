export function focusHistoryPart(source: HTMLElement | null, part: 'grid' | 'files' | 'diff') {
  const root = source?.closest('.workspace-main');
  const selector = part === 'grid' ? '.history-scroll' : part === 'files'
    ? '.commit-files-scroll button[tabindex="0"]' : '.lower-panel .diff-scroll';
  const target = root?.querySelector<HTMLElement>(selector)
    ?? (part === 'files' ? root?.querySelector<HTMLElement>('.commit-files-scroll, .history-files-empty') : null);
  target?.focus({ preventScroll: true });
}
