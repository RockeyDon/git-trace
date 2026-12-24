import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { ProjectWorkspace } from './app';
import { ProjectBrowser } from '../features/project-browser';
import './window-entry.css';

export type WindowContext = { kind: 'browser' } | { kind: 'project'; id: string; name: string; path: string };

export function validateWindowContext(value: unknown): WindowContext {
  if (typeof value !== 'object' || value === null) throw new Error('窗口上下文格式不符合约定');
  const context = value as Record<string, unknown>;
  if (context.kind === 'browser') return { kind: 'browser' };
  if (context.kind !== 'project' || typeof context.id !== 'string' || !context.id || typeof context.name !== 'string' || !context.name
    || typeof context.path !== 'string' || !context.path) throw new Error('窗口上下文格式不符合约定');
  return { kind: 'project', id: context.id, name: context.name, path: context.path };
}

export function App() {
  const [context, setContext] = useState<WindowContext | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    void listen('project-close-blocked', () => {
      if (active) setNotice('Git 操作正在执行，请等待完成，或在操作弹窗中取消后再关闭窗口。');
    }).then(dispose => { if (active) unlisten = dispose; else dispose(); }).catch(failure => {
      if (active) setNotice(String(failure));
    });
    return () => { active = false; unlisten?.(); };
  }, []);
  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    let generation = 0;
    const fail = (failure: unknown) => {
      if (active) setError(failure instanceof Error ? failure.message : String(failure));
    };
    const load = async () => {
      const current = ++generation;
      try {
        const value = validateWindowContext(await invoke('window_context'));
        if (active && current === generation) { setContext(value); setError(null); }
      } catch (failure) { if (current === generation) fail(failure); }
    };
    void (async () => {
      unlisten = await listen('project-context-changed', () => void load());
      if (!active) { unlisten(); return; }
      await load();
    })().catch(fail);
    return () => { active = false; unlisten?.(); };
  }, [attempt]);
  if (error) return <main className="window-message" role="alert"><p>{error}</p>
    <button className="operation-button" type="button" onClick={() => { setError(null); setAttempt(value => value + 1); }}>重试</button></main>;
  if (!context) return <main className="window-message" role="status">正在打开…</main>;
  return <>
    {context.kind === 'browser' ? <ProjectBrowser /> : <ProjectWorkspace project={context} />}
    {notice && <div className="window-notice" role="alert"><span>{notice}</span>
      <button type="button" onClick={() => setNotice(null)}>知道了</button></div>}
  </>;
}
