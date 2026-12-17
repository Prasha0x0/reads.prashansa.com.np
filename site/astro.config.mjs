import { defineConfig } from 'astro/config';

export default defineConfig({
  site: 'https://reads.prashansa.com.np',
  output: 'static',
  build: { inlineStylesheets: 'never' },
  devToolbar: { enabled: false },
  vite: {
    build: { assetsInlineLimit: 0 },
    worker: { format: 'es' },
  },
});
