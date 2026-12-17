if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  const listeners = new AbortController();
  const { signal } = listeners;
  let timer: number | undefined;
  let idle: number | undefined;

  function cancelIdle() {
    window.clearTimeout(timer);
    if (idle !== undefined) window.cancelIdleCallback(idle);
    idle = undefined;
  }

  function register() {
    if (signal.aborted) return;
    listeners.abort();
    cancelIdle();
    void navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(() => {});
  }

  function schedule() {
    cancelIdle();
    if (document.readyState !== 'complete' || document.visibilityState !== 'visible') return;
    timer = window.setTimeout(() => {
      if (document.visibilityState !== 'visible') return;
      if (typeof window.requestIdleCallback === 'function') {
        idle = window.requestIdleCallback(() => {
          if (document.visibilityState === 'visible') register();
        });
      } else register();
    }, 10_000);
  }

  for (const name of ['pointerdown', 'keydown', 'click', 'input', 'wheel', 'touchstart']) {
    window.addEventListener(name, register, { signal, capture: true, passive: true });
  }
  document.addEventListener('visibilitychange', schedule, { signal });
  window.addEventListener('load', schedule, { once: true, signal });
  schedule();
}
