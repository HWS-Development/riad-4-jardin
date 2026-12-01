import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { load } from 'cheerio';
import { handleRequest } from '../.ssr/live/entry.js';
import { applyPublished } from '../src/site/published-content.js';
import { imageUpstream } from '../src/site/live-media.js';
import { startLiveContent } from '../src/content/live.js';
import { pages, locales } from '../src/site/routes.js';

const defaults = JSON.parse(await readFile(new URL('../src/generated/defaults.json', import.meta.url)));
const image = 'a'.repeat(40) + '-1600x1200.jpg';
const document = (value, rev = 'published-1') => ({ _id: 'page-home-fr', _type: 'page', pageId: 'home', locale: 'fr', _rev: rev, _updatedAt: '2026-11-09T10:00:00Z', texts: [{ key: 'home.bookTitle', value }], seo: { title: `${value} | Riad 4 Jardins`, description: 'Une description publiée en direct depuis Sanity, disponible dans le HTML sans attente de reconstruction.' }, images: [{ key: 'hero/hero.jpg', alt: 'Photo publiée en direct', image: { asset: { url: `https://cdn.sanity.io/images/7041qvs5/production/${image}` }, crop: { left: 0.1, right: 0.1, top: 0, bottom: 0 } } }] });
const response = async (path, docs) => handleRequest(new Request(`https://riad4jardins.com${path}`), { fetchImpl: async (url, options) => {
  assert.equal(options.cache, 'no-store');
  assert.equal(new URL(url).hostname, '7041qvs5.api.sanity.io');
  assert.equal(new URL(url).searchParams.get('perspective'), 'published');
  return Response.json({ result: docs });
} });

test('a publication changes HTML, metadata, image and sitemap without rebuilding; FR stays separate from EN', async () => {
  const docs = [document('Publication A'), { ...document('Brouillon secret'), _id: 'drafts.page-home-fr' }, { ...document('Future release'), _id: 'versions.future.page-home-fr' }];
  let r = await response('/fr/', docs);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('Cache-Control'), 'no-store');
  let $ = load(await r.text());
  assert($('main').text().includes('Publication A'));
  assert.equal($('title').text(), 'Publication A | Riad 4 Jardins');
  assert(!$('main').text().includes('Brouillon secret'));
  assert(!$('main').text().includes('Future release'));
  assert($('meta[property="og:image"]').attr('content').startsWith('https://riad4jardins.com/api/image/?'));
  let payload = JSON.parse($('#page-data').text());
  assert.equal(payload.revisions['page-home-fr'], 'published-1');
  assert(payload.media[payload.images['hero/hero.jpg'].src].src.includes('/api/image/?'));
  assert.equal(payload.images['hero/hero.jpg'].alt, 'Photo publiée en direct');
  assert($('img').toArray().some(img => $(img).attr('src')?.includes('asset=' + image)));
  docs[0] = document('Publication B', 'published-2');
  $ = load(await (await response('/fr/', docs)).text());
  assert($('main').text().includes('Publication B'));
  assert(!$('main').text().includes('Publication A'));
  const english = await (await response('/en/', docs)).text();
  assert(!english.includes('Publication B'));
  r = await response('/api/content?path=%2Ffr%2F', docs); payload = await r.json();
  assert.equal(payload.texts['home.bookTitle'], 'Publication B');
  const xml = await (await response('/sitemap.xml', docs)).text();
  assert(xml.includes('2026-11-09T10:00:00.000Z'));
  assert.equal((xml.match(/<loc>/g) || []).length, 16);
});

test('removing a published field or unpublishing reverts to repository defaults, not a stale build publication', () => {
  const a = applyPublished(defaults, [document('New copy')], { requireComplete: false });
  assert.equal(a.locales.fr.texts['home.bookTitle'], 'New copy');
  const b = applyPublished(defaults, [{ ...document('New copy'), texts: [] }], { requireComplete: false });
  assert.equal(b.locales.fr.texts['home.bookTitle'], defaults.locales.fr.texts['home.bookTitle']);
  assert.deepEqual(applyPublished(defaults, [], { requireComplete: false }).locales.fr.texts, defaults.locales.fr.texts);
});

test('all 16 runtime routes retain their initial visible content, language, canonical and reciprocal alternates', async () => {
  for (const page of pages) for (const locale of locales) {
    const path = page.paths[locale];
    const r = await response(path, []); assert.equal(r.status, 200);
    const $ = load(await r.text());
    assert.equal($('html').attr('lang'), locale);
    assert.equal($('main h1').length, 1);
    assert($('main').text().length > 100);
    assert.equal($('link[rel="canonical"]').attr('href'), `https://riad4jardins.com${path}`);
    for (const language of locales) assert.equal($(`link[hreflang="${language}"]`).attr('href'), `https://riad4jardins.com${page.paths[language]}`);
    assert.equal($('script[src*="googletagmanager"]').attr('type'), 'text/plain');
  }
});

test('CMS failures do not masquerade as successful fresh JSON and fallback HTML is uncached with 503', async () => {
  const fetchImpl = async () => { throw new Error('offline'); };
  let r = await handleRequest(new Request('https://riad4jardins.com/fr/'), { fetchImpl });
  assert.equal(r.status, 503); assert.equal(r.headers.get('X-HWS-Content'), 'fallback');
  assert.equal(r.headers.get('Cache-Control'), 'no-store'); assert((await r.text()).includes('<main'));
  r = await handleRequest(new Request('https://riad4jardins.com/api/content?path=%2Ffr%2F'), { fetchImpl });
  assert.equal(r.status, 503); assert.deepEqual(await r.json(), { error: 'cms_unavailable' });
  r = await response('/fr/unknown-route/', []); assert.equal(r.status, 404);
  r = await response('/api/content?path=https://evil.test', []); assert.equal(r.status, 400);
});

test('image relay validates dimensions, crop and host, produces WebP and never accepts an arbitrary upstream', async () => {
  const params = new URLSearchParams({ asset: image, w: '640', rect: '160,0,1280,1200' });
  const upstream = imageUpstream(params);
  assert.equal(upstream.hostname, 'cdn.sanity.io'); assert.equal(upstream.searchParams.get('fm'), 'webp');
  assert.throws(() => imageUpstream(new URLSearchParams({ asset: 'https://evil.test/x', w: '640' })));
  assert.throws(() => imageUpstream(new URLSearchParams({ asset: image, w: '2000' })));
  assert.throws(() => imageUpstream(new URLSearchParams({ asset: image, w: '640', rect: '0,0,400,1200' })));
  const r = await handleRequest(new Request(`https://riad4jardins.com/api/image?${params}`), { fetchImpl: async url => {
    assert.equal(new URL(url).hostname, 'cdn.sanity.io'); return new Response('image-bytes', { headers: { 'Content-Type': 'image/webp' } });
  } });
  assert.equal(r.status, 200); assert.equal(r.headers.get('Content-Type'), 'image/webp'); assert(r.headers.get('Cache-Control').includes('immutable'));
});

test('SSE relay is published-only, page-scoped, same-origin and streamed without buffering', async () => {
  const r = await handleRequest(new Request('https://riad4jardins.com/api/events?path=%2Ffr%2F'), { fetchImpl: async url => {
    const query = new URL(url).searchParams.get('query');
    assert(query.includes('page-home-fr')); assert(query.includes('page-shared-fr')); assert(!query.includes('page-home-en'));
    assert(query.includes('drafts.**')); assert(query.includes('versions.**'));
    return new Response('event: welcome\ndata: {}\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  } });
  assert.equal(r.headers.get('Content-Type'), 'text/event-stream');
  assert((await r.text()).includes('event: welcome'));
  assert.equal((await handleRequest(new Request('https://riad4jardins.com/api/events?path=%2Ffake%2F'))).status, 404);
});

test('live client applies a published revision without reload and coalesces events during an in-flight read', async () => {
  class Events extends EventTarget {
    constructor(url) { super(); this.url = url; Events.current = this; }
    close() { this.closed = true; }
    emit(data) { const e = new Event('mutation'); e.data = JSON.stringify(data); this.dispatchEvent(e); }
  }
  const win = new EventTarget(), doc = Object.assign(new EventTarget(), { documentElement: { dataset: {} }, visibilityState: 'visible' });
  const initial = { path: '/fr/', pageId: 'home', locale: 'fr', live: { ids: ['page-home-fr'] }, revisions: { 'page-home-fr': 'a' } };
  let release, requests = 0;
  const updates = [];
  const stop = startLiveContent({ initial, EventSourceImpl: Events, windowImpl: win, documentImpl: doc, onData: value => updates.push(value), fetchImpl: async () => {
    requests++;
    if (requests === 1) await new Promise(resolve => { release = resolve; });
    return Response.json({ ...initial, revisions: { 'page-home-fr': requests === 1 ? 'a' : 'b' } });
  } });
  assert.equal(Events.current.url, '/api/events/?path=%2Ffr%2F');
  Events.current.emit({ documentId: 'page-home-fr', resultRev: 'b' });
  release(); await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(requests, 2); assert.equal(updates.length, 1); assert.equal(updates[0].revisions['page-home-fr'], 'b');
  doc.visibilityState = 'hidden'; doc.dispatchEvent(new Event('visibilitychange')); assert(Events.current.closed);
  stop();
});
