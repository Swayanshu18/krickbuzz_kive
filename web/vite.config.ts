import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

/** Writes sw.js with the list of built files, so the app opens offline after one visit. */
function serviceWorker(): Plugin {
  return {
    name: 'service-worker', apply: 'build',
    generateBundle(_options, bundle) {
      const files = ['/index.html', ...Object.keys(bundle).filter((f) => f !== 'index.html' && !f.endsWith('.map')).map((f) => `/${f}`), ...readdirSync(here('public')).map((f) => `/${f}`)]
        // Only the Latin font is needed; the browser fetches others if they are ever used.
        .filter((f) => !/\.woff2?$/.test(f) || /latin-(wdth|wght|standard)/.test(f) && !/latin-ext/.test(f));
      const version = createHash('sha256').update(files.join()).digest('hex').slice(0, 10);
      const source = readFileSync(here('sw.js'), 'utf8').replace('__VERSION__', version).replace('__FILES__', JSON.stringify(files));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}

export default defineConfig({
  root: here('.'),
  plugins: [react(), serviceWorker()],
  build: { outDir: here('../dist/web'), emptyOutDir: true, target: 'es2022' },
  server: { port: 5173, proxy: { '/api': 'http://localhost:4000', '/ws': { target: 'ws://localhost:4000', ws: true } } },
});
