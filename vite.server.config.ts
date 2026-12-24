import { defineConfig } from 'vite';

// Bundles the server and everything it needs into dist/server, so the finished app runs without node_modules.
export default defineConfig({
  publicDir: false,
  ssr: {
    noExternal: true,
    external: ['bufferutil', 'utf-8-validate'],
  },
  build: {
    ssr: 'src/server/index.ts',
    outDir: 'dist/server',
    emptyOutDir: true,
    target: 'node22',
    minify: false,
    rollupOptions: {
      output: { entryFileNames: 'index.js', chunkFileNames: 'chunks/[name]-[hash].js', format: 'es' },
    },
  },
});
