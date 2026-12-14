import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { alias: {
    '@': fileURLToPath(new URL('./src', import.meta.url)),
    shared: fileURLToPath(new URL('./shared', import.meta.url)),
    worker: fileURLToPath(new URL('./worker', import.meta.url)),
  } },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.ui.test.tsx'],
    restoreMocks: true,
    unstubGlobals: true,
  },
});
