function registerWhenIdle() {
  const register = () => {
    void navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(() => {
      // The page can still use the network when offline storage is unavailable.
    });
  };
  if ('requestIdleCallback' in window) {
    window.requestIdleCallback(register, { timeout: 1500 });
  } else {
    setTimeout(register, 0);
  }
}

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  if (document.readyState === 'complete') registerWhenIdle();
  else window.addEventListener('load', registerWhenIdle, { once: true });
}
