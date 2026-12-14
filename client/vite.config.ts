import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// VITE_STATIC=1 builds a serverless copy (relative paths, in-browser query engine) into dist-static/.
const STATIC = process.env.VITE_STATIC === '1';

export default defineConfig({
  plugins: [react()],
  base: STATIC ? './' : '/',
  build: STATIC ? { outDir: 'dist-static', emptyOutDir: true } : undefined,
  server: { port: 5173, proxy: { '/api': 'http://localhost:8787' } },
});
