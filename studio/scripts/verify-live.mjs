// Explicitly gated, reversible production verification. Uses the CLI session;
// never prints credentials and never edits bookings, prices or contact details.
/* global window, document */ // Only inside Playwright's browser callbacks.
import { getCliClient } from 'sanity/cli';
import { chromium } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { cms } from '../../src/site/cms.js';
import { site } from '../../src/site/config.js';

const client = getCliClient({ ...cms }).withConfig({ useCdn: false, timeout: 20000, maxRetries: 0 });
const report = { origin: site.origin, checkedAt: new Date().toISOString(), mutated: false, restored: false };
const directory = new URL('../../artifacts/', import.meta.url);
await mkdir(directory, { recursive: true });
const save = () => writeFile(new URL('live-publication-check.json', directory), JSON.stringify(report, null, 2));
let browser, original, field, marked, attempted = false;
try {
  const api = await fetch(`${site.origin}/api/content/?path=%2Ffr%2F`, { cache: 'no-store' });
  if (!api.ok || api.headers.get('X-HWS-Runtime') !== 'sanity-live-v1') throw new Error('Live runtime not deployed; no CMS mutation performed');
  const hooks = await client.request({ url: `/hooks/projects/${cms.projectId}` });
  report.webhooks = hooks.map(hook => ({ name: hook.name, enabled: hook.isDisabled !== true, destinationHost: new URL(hook.url).hostname }));
  if (report.webhooks.some(hook => hook.enabled && /(^|\.)(vercel\.com|cloudflare\.com|netlify\.com)$/.test(hook.destinationHost))) throw new Error('An active hosting webhook must be reviewed before a no-build publication test');
  original = await client.fetch('*[_id == "page-home-fr"][0]');
  const entry = original.texts.find(item => item.key === 'home.bookTitle');
  if (!entry?._key || typeof entry.value !== 'string') throw new Error('Expected managed copy slot not found');
  field = `texts[_key==${JSON.stringify(entry._key)}].value`;
  // An invisible word joiner proves a real revision reached the open browser
  // without presenting clients with fictitious commercial copy.
  marked = entry.value + '\u2060';
  report.original = { revision: original._rev, key: entry._key, value: entry.value };
  await save();
  if (process.env.CMS_VERIFY_WRITE !== 'true') throw new Error('Read-only check complete. Set CMS_VERIFY_WRITE=true to authorize the reversible publication test.');
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(`${site.origin}/fr/`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Refuser les cookies optionnels', exact: true }).click();
  await page.waitForFunction(() => document.documentElement.dataset.cmsSync === 'connected');
  const identity = await page.evaluate(() => { window.liveVerificationIdentity = crypto.randomUUID(); return window.liveVerificationIdentity; });
  const started = performance.now();
  // CAS refuses to overwrite a document edited since the backup was taken.
  attempted = true;
  const updated = await client.patch(original._id).ifRevisionId(original._rev).set({ [field]: marked }).commit({ visibility: 'sync' });
  report.mutated = true; report.publishedRevision = updated._rev; await save();
  await page.waitForFunction(value => [...document.querySelectorAll('main h2')].some(node => node.textContent === value), marked, { timeout: 20000 });
  report.openPageMs = Math.round(performance.now() - started);
  report.noReload = await page.evaluate(id => window.liveVerificationIdentity === id, identity);
  const fresh = await fetch(`${site.origin}/fr/`, { cache: 'no-store' });
  report.freshHtml = fresh.ok && (await fresh.text()).includes(marked);
  report.contentCache = fresh.headers.get('Cache-Control');
  if (!report.noReload || !report.freshHtml) throw new Error('Publication did not reach both open page and initial HTML');
  await save();
} catch (error) {
  report.error = error.message;
  process.exitCode = 1;
} finally {
  if (attempted) {
    try {
      const latest = await client.fetch('*[_id == "page-home-fr"][0]');
      const value = latest.texts.find(item => item._key === report.original.key)?.value;
      if (value === marked) {
        await client.patch(latest._id).ifRevisionId(latest._rev).set({ [field]: report.original.value }).commit({ visibility: 'sync' });
        const verify = await client.fetch('*[_id == "page-home-fr"][0]');
        report.restored = verify.texts.find(item => item._key === report.original.key)?.value === report.original.value;
        const publicData = await (await fetch(`${site.origin}/api/content/?path=%2Ffr%2F`, { cache: 'no-store' })).json();
        report.publicRestored = publicData.texts?.['home.bookTitle'] === report.original.value;
        if (!report.restored || !report.publicRestored) process.exitCode = 1;
      } else report.restorationNote = 'Concurrent edit detected; newer client text left untouched';
    } catch (error) { report.restorationError = error.message; process.exitCode = 1; }
  }
  await browser?.close(); await save();
  console.log(JSON.stringify({ runtimeChecked: true, mutated: report.mutated, restored: report.restored, publicRestored: report.publicRestored, webhooks: report.webhooks, noReload: report.noReload, freshHtml: report.freshHtml, openPageMs: report.openPageMs, error: report.error, restorationError: report.restorationError }));
}
