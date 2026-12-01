export function listenerUrl(path) {
  return `/api/events/?${new URLSearchParams({ path })}`;
}

export function applyLiveSeo(head, document) {
  const parsed = new DOMParser().parseFromString(`<head>${head}</head>`, 'text/html');
  document.title = parsed.title;
  // Do not reinsert analytics/cookie scripts or disturb focus/form state.
  const selectors = 'meta[name="description"],meta[name="robots"],meta[property^="og:"],meta[name^="twitter:"],link[rel="canonical"],link[rel="alternate"][hreflang],script[type="application/ld+json"]';
  document.head.querySelectorAll(selectors).forEach(node => node.remove());
  parsed.head.querySelectorAll(selectors).forEach(node => document.head.appendChild(document.importNode(node, true)));
}

// One native SSE listener per visible page. No polling interval or publication
// webhook/build. Re-fetch the query API (not apicdn) after each published event.
export function startLiveContent({ initial, onData, fetchImpl = fetch, EventSourceImpl = EventSource, windowImpl = window, documentImpl = document }) {
  if (!initial.live) return () => {};
  let stream, disposed = false, busy = false, dirty = false, timer, failures = 0;
  let signature = JSON.stringify(initial.revisions || {});
  const expected = new Map();
  const abort = new AbortController();
  const state = value => { documentImpl.documentElement.dataset.cmsSync = value; };
  const retry = () => {
    clearTimeout(timer);
    // Recovery only: a healthy publication is fetched immediately, with no
    // debounce/cache TTL. Backoff prevents a Sanity outage from hammering APIs.
    timer = setTimeout(() => refresh(), Math.min(30000, 250 * 2 ** Math.min(failures++, 7)));
  };
  async function refresh() {
    if (disposed || documentImpl.visibilityState === 'hidden') return;
    dirty = true;
    if (busy) return;
    busy = true;
    try {
      while (dirty && !disposed) {
        dirty = false;
        const response = await fetchImpl(`/api/content/?path=${encodeURIComponent(initial.path)}`, { cache: 'no-store', signal: AbortSignal.any([abort.signal, AbortSignal.timeout(12000)]) });
        if (!response.ok) throw new Error('Content temporarily unavailable');
        const next = await response.json();
        if (next.path !== initial.path || next.locale !== initial.locale || next.pageId !== initial.pageId || !next.live || !next.revisions) throw new Error('Unexpected content response');
        const lagging = [...expected].some(([id, revision]) => revision === null ? Object.hasOwn(next.revisions, id) : next.revisions[id] !== revision);
        if (lagging) { state('reconnecting'); retry(); continue; }
        expected.clear();
        const nextSignature = JSON.stringify(next.revisions);
        if (nextSignature !== signature) { onData(next); signature = nextSignature; }
        failures = 0; state('connected');
      }
    } catch {
      if (!disposed) { state('reconnecting'); retry(); }
    } finally { busy = false; }
  }
  function connect() {
    if (disposed || stream || documentImpl.visibilityState === 'hidden') return;
    state('connecting');
    stream = new EventSourceImpl(listenerUrl(initial.path));
    stream.addEventListener('welcome', () => { expected.clear(); clearTimeout(timer); refresh(); });
    stream.addEventListener('mutation', event => {
      try {
        const mutation = JSON.parse(event.data);
        if (initial.live.ids.includes(mutation.documentId)) {
          if (mutation.transition === 'disappear') expected.set(mutation.documentId, null);
          else if (mutation.resultRev) expected.set(mutation.documentId, mutation.resultRev);
        }
      } catch { /* A fresh public query is still safe when an event lacks detail. */ }
      clearTimeout(timer); refresh();
    });
    stream.addEventListener('error', () => { state('reconnecting'); retry(); });
    // Native EventSource retries transient disconnections. A server-requested
    // reconnect is handled explicitly as Sanity can send one before closing.
    stream.addEventListener('reconnect', () => { stream?.close(); stream = undefined; connect(); refresh(); });
    refresh();
  }
  function visibility() {
    if (documentImpl.visibilityState === 'hidden') { stream?.close(); stream = undefined; clearTimeout(timer); }
    else { connect(); refresh(); }
  }
  const pagehide = () => { stream?.close(); stream = undefined; clearTimeout(timer); };
  const pageshow = () => { connect(); refresh(); };
  documentImpl.addEventListener('visibilitychange', visibility);
  windowImpl.addEventListener('online', pageshow);
  windowImpl.addEventListener('pagehide', pagehide);
  windowImpl.addEventListener('pageshow', pageshow);
  connect();
  return () => {
    disposed = true; pagehide(); abort.abort();
    documentImpl.removeEventListener('visibilitychange', visibility);
    windowImpl.removeEventListener('online', pageshow);
    windowImpl.removeEventListener('pagehide', pagehide);
    windowImpl.removeEventListener('pageshow', pageshow);
  };
}
