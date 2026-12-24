import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const serverPort = Number(process.env.PORT) || 4242;

// Builds the website that runs in the browser.
export default defineConfig({
  root: 'src/web',
  publicDir: '../../public',
  plugins: [react()],
  build: {
    outDir: '../../dist/web',
    emptyOutDir: true,
    target: ['safari16.4', 'chrome111', 'firefox114'],
    chunkSizeWarningLimit: 900,
  },
  server: {
    port: 5173,
    host: true,
    proxy: {
      '/api': { target: `http://127.0.0.1:${serverPort}`, ws: true, xfwd: true },
    },
  },
});
