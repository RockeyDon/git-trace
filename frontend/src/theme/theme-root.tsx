import { useEffect, useState, type ReactNode } from 'react';
import { themeStore, useTheme } from './runtime';
import './theme-control.css';

export function ThemeRoot({ children }: { children: ReactNode }) {
  const state = useTheme();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => themeStore.start(), [attempt]);
  const retry = () => { if (state.ready) void themeStore.load(); else setAttempt(value => value + 1); };
  if (!state.ready) return <main className="window-message" role={state.error ? 'alert' : 'status'}>
    <p>{state.error || '正在加载主题…'}</p>
    {state.error && <button className="operation-button" type="button" onClick={retry}>重试</button>}
  </main>;
  return <>{children}{state.error && <div className="theme-notice" role="alert"><span>{state.error}</span>
    <button type="button" onClick={retry} disabled={state.busy}>重新读取</button></div>}</>;
}
