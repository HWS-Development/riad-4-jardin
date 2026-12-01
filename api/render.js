import { handleRequest } from '../.ssr/live/entry.js';
import { Readable } from 'node:stream';

export default async function handler(req, res) {
  try {
    const url = new URL(req.url, 'https://riad4jardins.com');
    const path = req.query?.__path;
    if (typeof path === 'string' && path.startsWith('/') && !path.startsWith('//')) url.pathname = path;
    url.searchParams.delete('__path');
    const controller = new AbortController();
    res.on('close', () => controller.abort());
    const response = await handleRequest(new Request(url, { method: req.method, signal: controller.signal }));
    if (!response) { res.statusCode = 404; res.end(); return; }
    res.statusCode = response.status;
    response.headers.forEach((value, key) => res.setHeader(key, value));
    if (response.headers.get('Content-Type')?.includes('text/event-stream') && req.method !== 'HEAD') {
      res.flushHeaders();
      const stream = Readable.fromWeb(response.body);
      stream.on('error', () => res.end());
      stream.pipe(res);
      return;
    }
    res.end(req.method === 'HEAD' ? undefined : Buffer.from(await response.arrayBuffer()));
  } catch { res.statusCode = 503; res.setHeader('Cache-Control', 'no-store'); res.end('Temporarily unavailable'); }
}
