import { useId } from 'react';
import './library-icon.css';

export function LibraryIcon({ kind }: { kind: 'folder' | 'project' }) {
  const gradientId = useId();
  const project = kind === 'project';
  const gradient = <defs><linearGradient id={gradientId} gradientUnits="userSpaceOnUse"
    x1={project ? 300 : 8} y1={project ? 260 : 14} x2={project ? 720 : 56} y2={project ? 740 : 52}>
    <stop className="library-symbol-start" /><stop className="library-symbol-end" offset="1" />
  </linearGradient></defs>;
  if (kind === 'project') return <svg className="library-icon library-icon-project" viewBox="192 192 640 640" aria-hidden="true" focusable="false">
    {gradient}
    <g stroke={`url(#${gradientId})`}>
    <path className="library-project-main" d="M374 311v403" />
    <path className="library-project-side"
      d="M374 512c0-82 62-114 129-114h41c63 0 106-32 106-87m0 202c0 59-44 99-106 99h-41c-68 0-129 29-129 102" />
    <g className="library-project-main-node"><circle cx="374" cy="311" r="46" /><circle cx="374" cy="512" r="46" /><circle cx="374" cy="714" r="46" /></g>
    <g className="library-project-side-node"><circle cx="650" cy="311" r="46" /><circle cx="650" cy="513" r="46" /></g>
    </g>
  </svg>;
  return <svg className="library-icon library-icon-folder" viewBox="0 0 64 64" aria-hidden="true" focusable="false">
    {gradient}
    <path className="library-folder-symbol" stroke={`url(#${gradientId})`}
      d="M9 22v-3a5 5 0 0 1 5-5h11l6 7h19a5 5 0 0 1 5 5v20a5 5 0 0 1-5 5H14a5 5 0 0 1-5-5V22" />
  </svg>;
}
