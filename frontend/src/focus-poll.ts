export function startFocusedPolling(window: Window, refresh: () => void, interval = 2000) {
  let timer: number | undefined;
  const stop = () => { window.clearInterval(timer); timer = undefined; };
  const start = () => {
    if (timer !== undefined || !window.document.hasFocus()) return;
    timer = window.setInterval(() => {
      if (window.document.hasFocus()) refresh();
      else stop();
    }, interval);
  };
  window.addEventListener('focus', start);
  window.addEventListener('blur', stop);
  start();
  return () => {
    stop();
    window.removeEventListener('focus', start);
    window.removeEventListener('blur', stop);
  };
}
