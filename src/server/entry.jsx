import { renderToString } from 'react-dom/server.edge';
import App from '../App.jsx';
import Home from '../pages/Home.jsx';
import Rooms from '../pages/Rooms.jsx';
import Spa from '../pages/Spa.jsx';
import Services from '../pages/Services.jsx';
import Restaurant from '../pages/Restaurant.jsx';
import Gallery from '../pages/Gallery.jsx';
import Contact from '../pages/Contact.jsx';
import NotFound from '../pages/NotFound.jsx';
import BookingConditions from '../pages/BookingConditions.jsx';
import defaults from '../generated/defaults.json';
import fallback from '../generated/content.json';
import media from '../generated/media.json';
import runtime from '../generated/runtime-template.json';
import { cms } from '../site/cms.js';
import { site } from '../site/config.js';
import { applyPublished, publishedQuery, publishedFilter } from '../site/published-content.js';
import { liveMedia, imageUpstream } from '../site/live-media.js';
import { pageData } from '../site/data.js';
import { pages, locales, resolveRoute, legacyRedirects } from '../site/routes.js';
import { seoHead, safeJson } from '../site/seo.js';

const components = { home: Home, rooms: Rooms, spa: Spa, services: Services, restaurant: Restaurant, gallery: Gallery, contact: Contact, conditions: BookingConditions, notFound: NotFound };
const noStore = { 'Cache-Control': 'no-store', 'CDN-Cache-Control': 'no-store', 'Vercel-CDN-Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const redirects = new Map(legacyRedirects());
export const runtimeVersion = 'sanity-live-v1';

export async function readPublished(fetchImpl = fetch) {
  const url = new URL(`https://${cms.projectId}.api.sanity.io/v${cms.apiVersion}/data/query/${cms.dataset}`);
  url.search = new URLSearchParams({ query: publishedQuery, perspective: 'published' }).toString();
  const response = await fetchImpl(url, { cache: 'no-store', signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error('CMS unavailable');
  // Missing/unpublished documents use repository defaults, never a draft or a
  // stale previous revision. Invalid publications fail closed (503 below).
  return applyPublished(defaults, (await response.json()).result, { requireComplete: false });
}

function withData(path, snapshot) {
  const data = pageData(path, snapshot, liveMedia(snapshot, media));
  data.revisions = snapshot.revisions || {};
  const route = resolveRoute(path);
  data.seoHead = seoHead(route, data, snapshot, { origin: runtime.origin, preview: runtime.preview });
  data.live = { ...cms, ids: [`page-${route.id}-${route.locale}`, `page-shared-${route.locale}`, 'site-settings'], version: runtimeVersion };
  return data;
}

function sitemap(snapshot) {
  const entries = pages.flatMap(page => locales.map(locale => {
    const updated = snapshot.locales[locale].pages[page.id]?.updatedAt;
    return `<url><loc>${runtime.origin}${page.paths[locale]}</loc>${updated ? `<lastmod>${new Date(updated).toISOString()}</lastmod>` : ''}${['fr', 'en', 'x-default'].map(lang => `<xhtml:link rel="alternate" hreflang="${lang}" href="${runtime.origin}${page.paths[lang === 'x-default' ? 'fr' : lang]}"/>`).join('')}</url>`;
  }));
  return `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">${entries.join('')}</urlset>`;
}

export async function handleRequest(request, { fetchImpl = fetch, assets } = {}) {
  const url = new URL(request.url), path = url.pathname.replace(/^(\/api\/(?:content|events|image))\/$/, '$1');
  if (!['GET', 'HEAD'].includes(request.method)) return new Response('Method not allowed', { status: 405, headers: { ...noStore, Allow: 'GET, HEAD' } });
  const response = (body, type, status = 200, extra = {}) => new Response(request.method === 'HEAD' ? null : body, { status, headers: { ...noStore, 'Content-Type': type, 'X-HWS-Runtime': runtimeVersion, ...extra } });
  if (['riad4jardin.com', 'www.riad4jardin.com', 'www.riad4jardins.com'].includes(url.hostname)) return Response.redirect(`${site.origin}${path}${url.search}`, 301);
  if (redirects.has(path)) return response(null, 'text/plain', 301, { Location: redirects.get(path) + url.search });
  if (path === '/api/events') {
    if (request.method !== 'GET') return response(null, 'text/plain', 405, { Allow: 'GET' });
    const selected = resolveRoute(url.searchParams.get('path') || '');
    if (selected.id === 'notFound') return response('Unknown page', 'text/plain', 404);
    const ids = [`page-${selected.id}-${selected.locale}`, `page-shared-${selected.locale}`, 'site-settings'];
    const upstream = new URL(`https://${cms.projectId}.api.sanity.io/v${cms.apiVersion}/data/listen/${cms.dataset}`);
    upstream.search = new URLSearchParams({ query: `*[${publishedFilter} && _id in ${JSON.stringify(ids)}]`, includeResult: 'false', includeMutations: 'false', visibility: 'query' }).toString();
    try {
      // Same-origin relay: no extra Sanity CORS permissions or client token.
      // End before Vercel's 60s ceiling; EventSource reconnects and re-queries.
      const result = await fetchImpl(upstream, { headers: { Accept: 'text/event-stream' }, signal: AbortSignal.any([request.signal, AbortSignal.timeout(45000)]) });
      if (!result.ok || !result.headers.get('Content-Type')?.includes('text/event-stream')) throw new Error('Listener unavailable');
      return response(result.body, 'text/event-stream', 200, { 'X-Accel-Buffering': 'no' });
    } catch { return response('Listener temporarily unavailable', 'text/plain', 503); }
  }
  if (path === '/api/image') {
    let upstream;
    try { upstream = imageUpstream(url.searchParams); } catch { return response('Invalid image', 'text/plain', 400); }
    try {
      const result = await fetchImpl(upstream, { method: request.method, signal: AbortSignal.timeout(15000), redirect: 'error' });
      if (!result.ok || !result.headers.get('Content-Type')?.startsWith('image/')) throw new Error('Image unavailable');
      return response(result.body, result.headers.get('Content-Type'), 200, { 'Cache-Control': 'public, max-age=31536000, immutable', 'CDN-Cache-Control': 'public, max-age=31536000', 'Vercel-CDN-Cache-Control': 'public, max-age=31536000' });
    } catch { return response('Image temporarily unavailable', 'text/plain', 502); }
  }
  const json = path === '/api/content';
  const routePath = json ? url.searchParams.get('path') : path;
  if (json && (!routePath?.startsWith('/') || routePath.startsWith('//') || routePath.length > 300 || routePath.includes('?'))) return response('Invalid path', 'text/plain', 400);
  if (!json && !['/sitemap.xml', '/llms.txt'].includes(path) && !/^\/(fr|en)(\/|$)/.test(path)) return assets ? assets.fetch(request) : null;
  const route = resolveRoute(routePath || '/fr/');
  let snapshot, degraded = false;
  try { snapshot = await readPublished(fetchImpl); }
  catch {
    if (json) return response(safeJson({ error: 'cms_unavailable' }), 'application/json', 503);
    snapshot = fallback; degraded = true;
  }
  if (path === '/sitemap.xml') return response(sitemap(snapshot), 'application/xml; charset=utf-8', degraded ? 503 : 200);
  if (path === '/llms.txt') return response(`# Riad 4 Jardins\n\n${pages.flatMap(page => locales.map(locale => `- [${page.label[locale]} (${locale})](${runtime.origin}${page.paths[locale]})`)).join('\n')}\n\nEmail: ${snapshot.settings.email}\nTelephone: ${snapshot.settings.phone}\n`, 'text/plain; charset=utf-8', degraded ? 503 : 200);
  const data = degraded ? pageData(route.path, snapshot, media) : withData(route.path, snapshot);
  if (json) return response(safeJson(data), 'application/json; charset=utf-8', route.id === 'notFound' ? 404 : 200);
  // Retain an operable, honest fallback during an outage; never cache stale HTML
  // or claim a failed CMS read was a fresh publication. Clients retry via SSE.
  if (degraded) data.live = { ...cms, ids: [`page-${route.id}-${route.locale}`, `page-shared-${route.locale}`, 'site-settings'], version: runtimeVersion };
  const head = seoHead(route, data, snapshot, { origin: runtime.origin, preview: runtime.preview, googleTagId: runtime.preview ? '' : site.googleTagId, googleVerification: runtime.googleVerification });
  const body = renderToString(<App Page={components[route.id]} data={data} />);
  const preloads = body.match(/<link rel="preload"[^>]*>/g) || [];
  const html = runtime.template.replace('<html lang="fr">', `<html lang="${route.locale}">`)
    .replace('<!--site-head-->', () => head + preloads.join(''))
    .replace('<!--site-body-->', () => body.replace(/<link rel="preload"[^>]*>/g, ''))
    .replace('<!--page-data-->', () => `<script id="page-data" type="application/json">${safeJson(data)}</script>`);
  return response(html, 'text/html; charset=utf-8', route.id === 'notFound' ? 404 : degraded ? 503 : 200, { 'X-HWS-Content': degraded ? 'fallback' : 'published', ...(degraded ? { 'Retry-After': '5' } : {}) });
}

export default { fetch(request, env) { return handleRequest(request, { assets: env.ASSETS }); } };
