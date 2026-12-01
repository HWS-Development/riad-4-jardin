import { cms } from './cms.js';

function parseAsset(value) {
  const match = /^([a-f0-9]{20,64})-(\d+)x(\d+)\.(jpg|jpeg|png|webp|avif|gif)$/.exec(value || '');
  if (!match || Number(match[2]) < 1 || Number(match[3]) < 1 || Number(match[2]) > 50000 || Number(match[3]) > 50000) throw new Error('Invalid Sanity image');
  return { name: match[0], width: Number(match[2]), height: Number(match[3]) };
}

export function imageUpstream(search) {
  const asset = parseAsset(search.get('asset'));
  const width = Number(search.get('w'));
  if (!Number.isInteger(width) || width < 1 || width > Math.min(1920, asset.width)) throw new Error('Invalid image width');
  const url = new URL(`https://cdn.sanity.io/images/${cms.projectId}/${cms.dataset}/${asset.name}`);
  url.search = new URLSearchParams({ w: String(width), fm: 'webp', q: '76', fit: 'max' }).toString();
  if (search.has('rect')) {
    const rect = search.get('rect').split(',').map(Number);
    if (rect.length !== 4 || rect.some(n => !Number.isInteger(n) || n < 0) || rect[2] < width || rect[3] < 1 || rect[0] + rect[2] > asset.width || rect[1] + rect[3] > asset.height) throw new Error('Invalid image crop');
    url.searchParams.set('rect', rect.join(','));
  }
  if (search.get('portrait') === '1') {
    const height = Math.round(width * 8 / 5);
    const availableHeight = search.has('rect') ? Number(search.get('rect').split(',')[3]) : asset.height;
    if (height > availableHeight) throw new Error('Portrait would upscale image');
    url.searchParams.set('h', String(height));
    url.searchParams.set('fit', 'crop');
  }
  return url;
}

// Public same-origin, content-addressed image URLs: a new upload never requires
// an encoder/build on the hosting platform. The proxy cannot fetch other hosts.
export function liveMedia(snapshot, fallbackMedia) {
  const media = { ...fallbackMedia };
  for (const locale of Object.values(snapshot.locales)) for (const image of Object.values(locale.images)) {
    const url = new URL(image.url);
    const prefix = `/images/${cms.projectId}/${cms.dataset}/`;
    if (url.origin !== 'https://cdn.sanity.io' || !url.pathname.startsWith(prefix) || url.search || url.hash) throw new Error('Invalid project image');
    const asset = parseAsset(url.pathname.slice(prefix.length));
    const crop = image.crop || { left: 0, top: 0, right: 0, bottom: 0 };
    const values = ['left', 'top', 'right', 'bottom'].map(key => crop[key] ?? 0);
    if (values.some(n => !Number.isFinite(n) || n < 0 || n >= 1)) throw new Error('Invalid image crop');
    const [left, top, right, bottom] = values;
    const rect = [Math.round(asset.width * left), Math.round(asset.height * top), asset.width - Math.round(asset.width * left) - Math.round(asset.width * right), asset.height - Math.round(asset.height * top) - Math.round(asset.height * bottom)];
    const width = rect[2], height = rect[3];
    if (width < 1 || height < 1) throw new Error('Empty image crop');
    const make = (max, portrait = false) => {
      const widths = [...new Set([320, 480, 640, 768, 1024, 1440, 1920, max].filter(w => w <= max))].sort((a, b) => a - b);
      const variants = widths.map(w => {
        const params = new URLSearchParams({ asset: asset.name, w: String(w) });
        if (values.some(Boolean)) params.set('rect', rect.join(','));
        if (portrait) params.set('portrait', '1');
        return { src: `/api/image/?${params}`, width: w };
      });
      return { src: (variants.find(item => item.width >= 1024) || variants.at(-1)).src, srcSet: variants.map(item => `${item.src} ${item.width}w`).join(', '), variants };
    };
    media[image.src] = { ...make(Math.min(width, 1920)), width, height };
    if (image.slot.startsWith('hero/') && height >= 2) media[image.src].portrait = make(Math.max(1, Math.min(768, width, Math.floor(height * 5 / 8))), true);
  }
  return media;
}
