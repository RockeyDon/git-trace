import type { ReactNode } from 'react';

export function PanelMessage({ children, loading = false }: { children: ReactNode; loading?: boolean }) {
  return <div className="panel-message" role={loading ? 'status' : undefined}>
    {loading && <span className="spinner" aria-hidden="true" />}{children}
  </div>;
}

export function PanelError({ title, message, retry }: { title: string; message: string; retry?: () => void }) {
  return <div className="panel-message panel-error">
    <div role="alert"><strong>{title}</strong><p>{message}</p></div>
    {retry && <button type="button" onClick={retry}>重试</button>}
  </div>;
}
