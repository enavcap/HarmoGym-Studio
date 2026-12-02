import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  base: './',
  test: { include: ['analysis.test.ts'] },
  resolve: { alias: { '@': fileURLToPath(new URL('./vendor/harmogym/src', import.meta.url)) } },
  build: {
    outDir: './dist',
    emptyOutDir: true,
    rolldownOptions: { input: fileURLToPath(new URL('./app.html', import.meta.url)) },
  },
});
