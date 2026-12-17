if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  const listeners = new AbortController();
  const { signal } = listeners;
  let timer: number | undefined;

  function register() {
    if (signal.aborted) return;
    listeners.abort();
    window.clearTimeout(timer);
    void navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(error => {
      console.warn('Offline access could not start.', error);
    });
  }

  function schedule() {
    window.clearTimeout(timer);
    if (document.readyState === 'complete' && document.visibilityState === 'visible') {
      timer = window.setTimeout(register, 10_000);
    }
  }

  for (const name of ['pointerdown', 'keydown', 'click', 'input', 'wheel', 'touchstart']) {
    window.addEventListener(name, register, { signal, capture: true, passive: true });
  }
  document.addEventListener('visibilitychange', schedule, { signal });
  window.addEventListener('load', schedule, { once: true, signal });
  schedule();
}
