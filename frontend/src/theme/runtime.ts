import { useSyncExternalStore } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { createThemeStore } from './store';

export const themeStore = createThemeStore({
  load: () => invoke('theme_load'),
  save: config => invoke('theme_save', { config }),
  listen: changed => listen('theme-changed', changed),
  media: matchMedia('(prefers-color-scheme: dark)'),
  apply: theme => { document.documentElement.dataset.theme = theme; },
});

export function useTheme() {
  return useSyncExternalStore(themeStore.subscribe, themeStore.getSnapshot);
}
