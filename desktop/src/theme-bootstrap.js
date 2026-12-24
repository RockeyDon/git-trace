(() => {
  const config = __GITTRACE_THEME_CONFIG__;
  const mode = config?.mode ?? 'system';
  const apply = () => {
    const root = document.documentElement;
    if (!root) return false;
    const theme = mode === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : mode;
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
    root.style.background = `var(--canvas, ${theme === 'dark' ? '#1b2230' : '#fff'})`;
    root.style.color = `var(--fg, ${theme === 'dark' ? '#d6deeb' : '#1d293b'})`;
    return true;
  };
  if (!apply()) {
    const observer = new MutationObserver(() => { if (apply()) observer.disconnect(); });
    observer.observe(document, { childList: true, subtree: true });
  }
  addEventListener('DOMContentLoaded', () => {
    const root = document.documentElement;
    for (const property of ['color-scheme', 'background', 'color']) root.style.removeProperty(property);
  }, { once: true });
})();
