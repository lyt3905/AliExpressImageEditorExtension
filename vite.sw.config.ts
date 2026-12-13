import { defineConfig } from 'vite';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = dirname(fileURLToPath(import.meta.url));

/** Service worker build: single ESM file, no code splitting. */
export default defineConfig({
  root: resolve(rootDir, 'src'),
  // Same reason as vite.config.ts: `.env*` lives at the repo root, not under src/.
  envDir: rootDir,
  publicDir: false,
  plugins: [{
    name: 'register-built-background-worker',
    generateBundle(_, bundle) {
      const entry = Object.values(bundle).find(file => file.type === 'chunk' && file.isEntry);
      if (!entry) throw new Error('Missing workflow service worker');
      const manifest = JSON.parse(readFileSync(resolve(rootDir, 'public/manifest.json'), 'utf8'));
      manifest.background.service_worker = entry.fileName;
      this.emitFile({ type: 'asset', fileName: 'manifest.json', source: JSON.stringify(manifest, null, 2) });
    },
  }],
  base: './',
  build: {
    outDir: resolve(rootDir, 'dist'),
    emptyOutDir: false,
    copyPublicDir: false,
    target: 'chrome114',
    sourcemap: false,
    rollupOptions: {
      input: resolve(rootDir, 'src/background/service-worker.ts'),
      output: {
        format: 'es',
        entryFileNames: 'service-worker-[hash].js',
        inlineDynamicImports: true,
      },
    },
  },
});
