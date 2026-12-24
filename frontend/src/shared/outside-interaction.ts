const owners = new Map<HTMLElement, HTMLElement | null>();

export function registerFloatingPanel(panel: HTMLElement, owner: HTMLElement | null): () => void {
  owners.set(panel, owner);
  return () => { owners.delete(panel); };
}

export function withinFloatingBoundary(target: Node | null, roots: readonly HTMLElement[]): boolean {
  if (!target) return false;
  if (roots.some(root => root.contains(target))) return true;
  for (const [panel, owner] of owners) {
    if (panel.contains(target) && owner && withinFloatingBoundary(owner, roots)) return true;
  }
  return false;
}

export function listenOutsideInteraction(roots: () => readonly HTMLElement[], onOutside: () => void): () => void {
  let pointer: number | null = null;
  let released: number | null = null;
  const inside = (target: EventTarget | null) => target instanceof Node && withinFloatingBoundary(target, roots());
  const reset = () => { pointer = null; released = null; };
  const down = (event: PointerEvent) => {
    reset();
    if (event.button === 0 && event.isPrimary && !inside(event.target)) pointer = event.pointerId;
  };
  const up = (event: PointerEvent) => {
    if (event.button !== 0 || event.pointerId !== pointer) return;
    const target = document.elementFromPoint(event.clientX, event.clientY);
    if (!inside(target ?? event.target)) released = event.pointerId;
    pointer = null;
  };
  const cancel = (event: PointerEvent) => { if (event.pointerId === pointer || event.pointerId === released) reset(); };
  const click = (event: MouseEvent) => {
    const matching = !('pointerId' in event) || event.pointerId === released;
    const outside = event.isTrusted && event.button === 0 && event.detail > 0 && released !== null && matching;
    reset();
    if (outside) onOutside();
  };
  document.addEventListener('pointerdown', down, true);
  document.addEventListener('pointerup', up, true);
  document.addEventListener('pointercancel', cancel, true);
  document.addEventListener('click', click, true);
  window.addEventListener('blur', reset);
  return () => {
    document.removeEventListener('pointerdown', down, true);
    document.removeEventListener('pointerup', up, true);
    document.removeEventListener('pointercancel', cancel, true);
    document.removeEventListener('click', click, true);
    window.removeEventListener('blur', reset);
  };
}
