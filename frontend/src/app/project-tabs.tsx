import { useEffect, useRef } from 'react';
import type { KeyboardEvent } from 'react';
import { Icon } from '../shared/icons';
import type { ProjectTab } from './tab-session';

export function ProjectTabs({ tabs, active, busy, failed, onActivate, onClose }: {
  tabs: ProjectTab[]; active: string; busy: ReadonlySet<string>; failed: ReadonlySet<string>;
  onActivate: (key: string) => void; onClose: (key: string) => void;
}) {
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    strip.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active, tabs.length]);
  const keydown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const keys = ['library', ...tabs.map(tab => tab.key)];
    const index = keys.indexOf(active);
    const target = ({ ArrowLeft: keys[(index + keys.length - 1) % keys.length], ArrowRight: keys[(index + 1) % keys.length],
      Home: keys[0], End: keys.at(-1) } as Record<string, string | undefined>)[event.key];
    if (!target) return;
    event.preventDefault();
    onActivate(target);
    requestAnimationFrame(() => strip.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus());
  };
  return <nav className="project-tabs" aria-label="项目" data-keyboard-scope="tabs">
    <div className="project-tabs-list" role="tablist" aria-label="打开的项目" ref={strip} onKeyDown={keydown}>
      <div className={`project-tab-item project-tab-library-item${active === 'library' ? ' is-active' : ''}`}>
        <button type="button" role="tab" id="project-tab-library" aria-controls="project-view-library" aria-selected={active === 'library'}
          tabIndex={active === 'library' ? 0 : -1} className="project-tab project-tab-library" onClick={() => onActivate('library')}>
          <span className="project-tab-icon"><Icon name="project" /></span>项目库
        </button>
      </div>
      {tabs.map(tab => <div className={`project-tab-item${active === tab.key ? ' is-active' : ''}`} key={tab.key}>
        <button type="button" role="tab" id={`project-tab-${tab.key}`} aria-controls={`project-view-${tab.key}`} aria-selected={active === tab.key}
          tabIndex={active === tab.key ? 0 : -1} title={tab.path} className="project-tab" onClick={() => onActivate(tab.key)}>
          <span className="project-tab-icon"><Icon name="repository" /></span>
          <span className="project-tab-name">{tab.name}</span>{tab.branch && <span className="project-tab-branch">{tab.branch}</span>}
          {(tab.error || failed.has(tab.key)) && <span className="project-tab-state is-error" aria-label={tab.error ? '打开失败' : '操作失败'}>!</span>}
          {busy.has(tab.key) && <span className="project-tab-state" aria-label="操作正在执行">●</span>}
        </button>
        <button type="button" className="project-tab-close" aria-label={`关闭 ${tab.name}`} title="关闭项目" onClick={() => onClose(tab.key)}>
          <Icon name="close" />
        </button>
      </div>)}
    </div>
  </nav>;
}
