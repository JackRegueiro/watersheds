import { defineConfig } from 'vite';

export default defineConfig({
  base: './', // relative paths, so the built site works from any folder or subdomain
  worker: { format: 'es' },
  build: { target: 'esnext', chunkSizeWarningLimit: 1600 },
  optimizeDeps: { exclude: ['maplibre-gl'] },
});
