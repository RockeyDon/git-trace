const paths = {
  history: <><circle cx="12" cy="12" r="8" /><path d="M12 7.8v4.5l3 1.7" /></>,
  branch: <><circle cx="7" cy="5" r="2" /><circle cx="17" cy="6" r="2" /><circle cx="7" cy="19" r="2" /><path d="M7 7v10m10-9c0 5-10 2-10 7" /></>,
  remote: <><rect x="3.5" y="4.5" width="17" height="11" rx="2" /><path d="M8 19.5h8M12 15.5v4" /></>,
  tag: <><path d="M3.5 4.5h8l8 8-7 7-9-9z" /><circle cx="7.5" cy="8.5" r=".8" /></>,
  repository: <path d="M4 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" />,
  folder: <path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10H3zM3 10h18" />,
  folderPlus: <><path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10H3z" /><path d="M9 13h6m-3-3v6" /></>,
  project: <><rect x="4" y="3" width="16" height="18" rx="2" /><path d="M8 3v18M12 8h4m-4 4h4m-4 4h3" /></>,
  arrowUp: <path d="M12 20V4m-6 6 6-6 6 6" />,
  commit: <><path d="M12 3v5m0 8v5" /><circle cx="12" cy="12" r="4" /></>,
  diff: <path d="m9 7-5 5 5 5m6-10 5 5-5 5" />,
  file: <path d="M7 3.5h6l5 5V19a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 6 19V5a1.5 1.5 0 0 1 1-1.5zm6 0v5h5" />,
  stage: <path d="M6 12h12M12 6v12" />,
  unstage: <path d="M6 12h12" />,
  edit: <><path d="m5 15 10-10 4 4L9 19l-5 1zM13 7l4 4" /></>,
  rename: <path d="M4 12h16m-6-6 6 6-6 6" />,
  copy: <><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V4H4v12h4" /></>,
  terminal: <><path d="m5 7 5 5-5 5M13 17h6" /><rect x="2.5" y="3.5" width="19" height="17" rx="2" /></>,
  play: <path d="m8 5 11 7-11 7z" />,
  chevronDown: <path d="m6 9 6 6 6-6" />,
  chevronRight: <path d="m9 6 6 6-6 6" />,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  search: <><circle cx="10" cy="10" r="6" /><path d="m15 15 5 5" /></>,
  filter: <path d="M4 5h16l-6 6.5V18l-4 2v-8.5z" />,
  sidebar: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M9 4v16" /></>,
  stash: <><path d="M4 8h16v12H4zM3 4h18v4H3zM9 12h6" /></>,
  check: <path d="m5 12 4 4L19 6" />,
  refresh: <><path d="M20 6v5h-5M4 18v-5h5" /><path d="M5.1 8A7 7 0 0 1 17 5.5L20 11M4 13l3 5.5A7 7 0 0 0 18.9 16" /></>,
  userSwitch: <><circle cx="8" cy="7" r="3" /><path d="M2 20v-2a6 6 0 0 1 9-5.2M14 7h8m-3-3 3 3-3 3M22 17h-8m3-3-3 3 3 3" /></>,
  sun: <><circle cx="12" cy="12" r="4" /><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" /></>,
  moon: <path d="M20 14.2A8.5 8.5 0 0 1 9.8 4a8.5 8.5 0 1 0 10.2 10.2z" />,
  monitor: <><rect x="3" y="4" width="18" height="13" rx="2" /><path d="M8 21h8m-4-4v4" /></>,
  keyboard: <><rect x="2.5" y="5.5" width="19" height="13" rx="2" /><path d="M6 10h1m3 0h1m3 0h1m3 0h.5M6 13h1m3 0h1m3 0h1M7 16h10" /></>,
};

export type IconName = keyof typeof paths;

export function Icon({ name }: { name: IconName }) {
  return <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round"
    strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}
