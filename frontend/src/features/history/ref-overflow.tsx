import { useId, useLayoutEffect, useRef, useState } from 'react';
import { ProjectPortal, useProjectActive } from '../../shared/project-scope';
import { Icon } from '../../shared/icons';
import { listenOutsideInteraction, registerFloatingPanel, withinFloatingBoundary } from '../../shared/outside-interaction';
import { menuItems, useRepositoryOperations, type Target } from '../repository-operations';
import type { RepositoryRef } from './history';
import { shortRef } from './format';
import './ref-overflow.css';

function clamp(value: number, min: number, max: number) { return Math.max(min, Math.min(max, value)); }

const refKindLabels: Record<RepositoryRef['kind'], string> = { branch: '本地分支', remote: '远端分支', tag: '标签' };
const panelMargin = 8;
const panelGap = 5;
const panelMaxHeight = 280;

function targetFor(ref: RepositoryRef): Target {
  const kind = ref.kind === 'branch' ? 'localBranch' : ref.kind === 'remote' ? 'remoteBranch' : 'tag';
  return { kind, name: ref.name, oid: ref.oid };
}

export function RefBadge({ refItem, tabIndex = -1 }: { refItem: RepositoryRef; tabIndex?: number }) {
  return <ReferencePopover refItem={refItem} tabIndex={tabIndex} />;
}

export function RefOverflow({ refs, hiddenCount }: { refs: RepositoryRef[]; hiddenCount: number }) {
  return hiddenCount > 0 ? <ReferencePopover refs={refs} hiddenCount={hiddenCount} /> : null;
}

function ReferencePopover(props: ({ refItem: RepositoryRef } | { refs: RepositoryRef[]; hiddenCount: number }) & { tabIndex?: number }) {
  const active = useProjectActive();
  useLayoutEffect(() => { if (!active) setOpen(false); }, [active]);
  const refItem = 'refItem' in props ? props.refItem : undefined;
  const refs = 'refs' in props ? props.refs : undefined;
  const hiddenCount = 'hiddenCount' in props ? props.hiddenCount : 0;
  const ops = useRepositoryOperations();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<RepositoryRef | null>(null);
  const detail = refItem ?? selected;
  const target = detail && targetFor(detail);
  const panelId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    const trigger = triggerRef.current;
    const panel = panelRef.current;
    if (!active || !open || !trigger || !panel) return;

    let anchorVisible = true;
    const positionPanel = () => {
      const anchor = trigger.getBoundingClientRect();
      const viewportWidth = document.documentElement.clientWidth;
      const viewportHeight = document.documentElement.clientHeight;
      const below = viewportHeight - panelMargin - panelGap - anchor.bottom;
      const above = anchor.top - panelMargin - panelGap;
      const preferredHeight = Math.min(panelMaxHeight, panel.scrollHeight + panel.offsetHeight - panel.clientHeight);
      const showAbove = below < preferredHeight && above > below;
      const height = Math.max(0, Math.min(panelMaxHeight, showAbove ? above : below));
      panel.style.left = `${clamp(anchor.left, panelMargin, viewportWidth - panelMargin - panel.offsetWidth)}px`;
      panel.style.maxHeight = `${height}px`;
      panel.style.top = `${showAbove ? anchor.top - panelGap - panel.offsetHeight : anchor.bottom + panelGap}px`;
      panel.style.visibility = anchorVisible && height > 0 ? 'visible' : 'hidden';
    };

    const onScroll = (event: Event) => {
      if (event.target !== panel) positionPanel();
    };

    positionPanel();
    const resizeObserver = new ResizeObserver(positionPanel);
    for (let node: HTMLElement | null = trigger; node; node = node.parentElement) resizeObserver.observe(node);
    const intersectionObserver = new IntersectionObserver(([entry]) => {
      anchorVisible = entry.isIntersecting;
      positionPanel();
    });
    intersectionObserver.observe(trigger);
    window.addEventListener('resize', positionPanel);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      resizeObserver.disconnect();
      intersectionObserver.disconnect();
      window.removeEventListener('resize', positionPanel);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [active, open, refs, detail]);

  useLayoutEffect(() => {
    const trigger = triggerRef.current;
    const panel = panelRef.current;
    if (!active || !open || !trigger || !panel) return;
    panel.focus({ preventScroll: true });

    const isInside = (target: Node | null) => withinFloatingBoundary(target, [trigger, panel]);
    const unregister = registerFloatingPanel(panel, trigger);
    const outside = listenOutsideInteraction(() => [trigger, panel], () => setOpen(false));

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const focused = document.activeElement;
      if (focused && focused !== document.body && !isInside(focused)) return;
      if (focused && isInside(focused) && !panel.contains(focused) && !trigger.contains(focused)) return;
      if (isInside(document.activeElement) || document.activeElement === document.body) {
        event.preventDefault();
        trigger.focus({ preventScroll: true });
      }
      setOpen(false);
    };

    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      outside(); unregister();
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [active, open]);

  useLayoutEffect(() => {
    if (active && open) panelRef.current?.focus({ preventScroll: true });
  }, [active, open, detail]);

  return <>
    <button ref={triggerRef} className={refItem ? `ref-badge ref-${refItem.kind}` : 'ref-overflow-trigger'} type="button" title={refItem?.name}
      tabIndex={props.tabIndex ?? -1}
      aria-label={refItem ? `查看引用 ${refItem.name}` : `查看此提交的全部引用（另有 ${hiddenCount} 个）`}
      aria-expanded={open} aria-controls={open ? panelId : undefined}
      onDoubleClick={(event) => event.stopPropagation()} onContextMenu={event => {
        if (refItem) ops.showMenu(event, targetFor(refItem));
        else { event.preventDefault(); event.stopPropagation(); }
      }}
      onClick={(event) => {
        event.stopPropagation();
        if (open) triggerRef.current?.focus({ preventScroll: true });
        setSelected(null);
        setOpen(!open);
      }}>
      {refItem ? <><Icon name={refItem.kind} /><span className="truncate">{shortRef(refItem)}</span></> : `+${hiddenCount}`}
    </button>
    {open && <ProjectPortal><section ref={panelRef} id={panelId} className="ref-overflow-panel" data-keyboard-overlay="true"
      aria-labelledby={`${panelId}-title`} tabIndex={-1}
      onClick={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}
       onDragStart={(event) => event.stopPropagation()} onContextMenu={(event) => event.stopPropagation()} onKeyDown={event => {
         if (event.key !== 'Tab' || event.metaKey || event.ctrlKey || event.altKey) return;
         event.stopPropagation();
        const buttons = Array.from(panelRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        event.preventDefault();
        if (!buttons.length) { setOpen(false); triggerRef.current?.focus(); return; }
        buttons[(index + (event.shiftKey ? buttons.length - 1 : 1)) % buttons.length]?.focus();
      }}>
      <h3 id={`${panelId}-title`} className="ref-overflow-title">{detail ? '引用详情' : '引用'}</h3>
      {detail && target ? <>
        <dl className="ref-detail-fields">
          <dt>名称</dt><dd className="mono">{detail.name}</dd>
          <dt>类型</dt><dd>{refKindLabels[detail.kind]}</dd>
          <dt>目标 ID</dt><dd className="mono">{detail.oid}</dd>
        </dl>
        <div className="ref-detail-actions" role="group" aria-label="引用操作">
          {refs && <button type="button" onClick={() => setSelected(null)}>返回引用列表</button>}
          {menuItems(target, ops.context, ops.busy).map(({ action, label, danger, disabled }) =>
            action !== 'openFile' && action !== 'copyOid' && <button key={action} type="button" data-danger={danger} disabled={disabled} onClick={() => {
               setOpen(false);
               triggerRef.current?.focus({ preventScroll: true });
              ops.open(action, target);
            }}>{label}</button>)}
        </div>
      </> : <ul className="ref-overflow-list" aria-label="全部引用">
        {refs?.map((ref) => <li key={`${ref.kind}:${ref.name}`}><button type="button" className="ref-overflow-item" title={ref.name}
          onClick={() => setSelected(ref)} onContextMenu={event => ops.showMenu(event, targetFor(ref))}>
          <span className="ref-overflow-kind" data-kind={ref.kind}>{refKindLabels[ref.kind]}</span>
          <span className="ref-overflow-name">{shortRef(ref)}</span>
        </button></li>)}
      </ul>}
    </section></ProjectPortal>}
  </>;
}
