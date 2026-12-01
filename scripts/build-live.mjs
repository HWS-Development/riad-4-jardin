import { readFile, writeFile, rm, mkdir, access } from 'node:fs/promises';
import { build, mergeConfig } from 'vite';
import config from '../vite.config.js';
import { pages, locales } from '../src/site/routes.js';

// Preserve the existing optional local-media publication workflow. Repositories
// without that separately managed catalogue still build without missing tools.
let hasLocalMedia = false;
try { await access(new URL('../media-local/manifest.json', import.meta.url)); hasLocalMedia = true; } catch (error) { if (error.code !== 'ENOENT') throw error; }
if (hasLocalMedia) {
  const { finalize } = await import('../tools/finalize-local-media.mjs');
  finalize(process.cwd());
}
await mkdir(new URL('../src/generated/', import.meta.url), { recursive: true });
await writeFile(new URL('../src/generated/runtime-template.json', import.meta.url), await readFile(new URL('../dist/.live/template.json', import.meta.url)));
await build(mergeConfig(config, {
  configFile: false,
  ssr: { noExternal: true },
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: { ssr: 'src/server/entry.jsx', outDir: '.ssr/live', emptyOutDir: true, manifest: false, minify: true, rollupOptions: { output: { inlineDynamicImports: true, entryFileNames: 'entry.js' } } },
}));
const bundle = await readFile(new URL('../.ssr/live/entry.js', import.meta.url), 'utf8');
// Cloudflare Pages advanced-mode Worker. Static media bypasses the Worker;
// HTML and the JSON/image APIs do not depend on a Pages build after Publish.
await writeFile(new URL('../dist/_worker.js', import.meta.url), bundle);
await writeFile(new URL('../dist/_routes.json', import.meta.url), JSON.stringify({ version: 1, include: ['/*'], exclude: ['/assets/*', '/media/*', '/licenses/*', '/favicon.png'] }));
await rm(new URL('../dist/.live/', import.meta.url), { recursive: true, force: true });
if (process.env.VERCEL === '1') {
  // Vercel tests the static filesystem before fallback rewrites. Canonical
  // documents must not shadow the SSR function; the bundled fallback snapshot
  // remains available in the function itself. Keep static files locally/Pages.
  for (const path of [...pages.flatMap(page => locales.map(locale => `${page.paths[locale].slice(1)}index.html`)), 'sitemap.xml', 'llms.txt']) {
    await rm(new URL(`../dist/${path}`, import.meta.url), { force: true });
  }
}
console.log('Live CMS: portable SSR + publication SSE + same-origin WebP proxy; no content rebuild required.');
