// Local-only controlled CMS. Never deployed and never writes to Sanity.
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { handleRequest } from '../../.ssr/live/entry.js';

let revision = 0, docs = [], unavailable = false;
const listeners = new Set();
const dir = resolve('dist');
const types = { '.js': 'text/javascript', '.css': 'text/css', '.webp': 'image/webp', '.avif': 'image/avif', '.png': 'image/png', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const fetchImpl = async (url, options = {}) => {
  if (String(url).includes('/data/listen/')) {
    let member;
    const stream = new ReadableStream({ start(controller) {
      member = controller; listeners.add(controller);
      controller.enqueue(new TextEncoder().encode('event: welcome\ndata: {}\n\n'));
      options.signal?.addEventListener('abort', () => { listeners.delete(controller); try { controller.close(); } catch { /* already closed */ } }, { once: true });
    }, cancel() { listeners.delete(member); } });
    return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
  }
  if (String(url).includes('/data/query/')) return unavailable ? new Response('', { status: 503 }) : Response.json({ result: docs });
  return fetch(url, options);
};
createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1:4187');
  if (url.pathname === '/__test/publish' && req.method === 'POST') {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const value = JSON.parse(raw || '{}');
    unavailable = Boolean(value.unavailable);
    docs = [{ _id: 'page-home-fr', _type: 'page', locale: 'fr', pageId: 'home', _rev: `test-${++revision}`, texts: [{ key: 'home.bookTitle', value: value.text || 'Titre initial du test' }], seo: { title: `${value.text || 'Titre initial du test'} | Riad 4 Jardins`, description: 'Publication de test locale pour vérifier les contenus et le référencement sans reconstruire le site.' } }];
    const event = `event: mutation\ndata: ${JSON.stringify({ documentId: 'page-home-fr', resultRev: docs[0]._rev, transition: 'update' })}\n\n`;
    for (const controller of listeners) try { controller.enqueue(new TextEncoder().encode(event)); } catch { listeners.delete(controller); }
    res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ publishedAt: Date.now(), revision })); return;
  }
  try {
    const controller = new AbortController(); res.on('close', () => controller.abort());
    const response = await handleRequest(new Request(url, { method: req.method, signal: controller.signal }), { fetchImpl });
    if (response) {
      res.writeHead(response.status, Object.fromEntries(response.headers));
      if (response.headers.get('Content-Type') === 'text/event-stream') {
        res.flushHeaders(); const stream = Readable.fromWeb(response.body); stream.on('error', () => res.end()); stream.pipe(res); return;
      }
      res.end(req.method === 'HEAD' ? undefined : Buffer.from(await response.arrayBuffer())); return;
    }
    const file = resolve(dir, '.' + url.pathname);
    if (!file.startsWith(dir + sep)) throw new Error('Invalid path');
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': types[extname(file)] || 'text/plain' }); res.end(data);
  } catch { if (!res.headersSent) res.writeHead(404); res.end(); }
}).listen(4187, '127.0.0.1', () => console.log('Controlled live CMS at http://127.0.0.1:4187'));
