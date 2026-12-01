import { pages, locales } from './routes.js';
import { mediaSlots } from './media-slots.js';
import { validateConditions } from './conditions.js';

export const publishedFilter = '(_type == "page" || _type == "siteSettings") && !(_id in path("drafts.**")) && !(_id in path("versions.**"))';
export const publishedQuery = `*[${publishedFilter}]{..., images[]{..., image{...,asset->{_id,url,metadata{dimensions}}},asset->{_id,url,metadata{dimensions}}}}`;

export function setKnown(object, path, value) {
  const keys = path.split('.');
  if (keys.some(key => ['__proto__', 'prototype', 'constructor'].includes(key))) throw new Error('Invalid editorial key');
  let target = object;
  for (const key of keys.slice(0, -1)) {
    if (!Object.hasOwn(target, key)) throw new Error(`Unknown translation ${path}`);
    target = target[key];
  }
  if (!Object.hasOwn(target, keys.at(-1))) throw new Error(`Unknown translation ${path}`);
  target[keys.at(-1)] = value;
}

export function applySettings(current, values) {
  const next = { ...current };
  for (const key of ['email', 'phone', 'phoneDisplay', 'whatsapp', 'streetAddress', 'postalCode', 'mapsUrl', 'mapsEmbedUrl', 'instagram', 'linkedin']) {
    if (typeof values[key] === 'string') next[key] = values[key].trim();
  }
  for (const key of ['latitude', 'longitude']) if (values[key] !== undefined) {
    const limit = key === 'latitude' ? 90 : 180;
    if (!Number.isFinite(values[key]) || Math.abs(values[key]) > limit) throw new Error(`Invalid coordinate: ${key}`);
    next[key] = values[key];
  }
  if (!/^\S+@\S+\.\S+$/.test(next.email)) throw new Error('Invalid contact email');
  if (!/^\+[1-9]\d{7,14}$/.test(next.phone) || !/^[1-9]\d{7,14}$/.test(next.whatsapp)) throw new Error('Invalid phone/WhatsApp number');
  for (const key of ['mapsUrl', 'mapsEmbedUrl', 'instagram', 'linkedin']) {
    if (!next[key]) continue;
    const url = new URL(next[key]);
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error(`Invalid HTTPS URL: ${key}`);
    if (key === 'mapsEmbedUrl' && !(url.hostname === 'www.google.com' && url.pathname.startsWith('/maps') && (url.pathname.startsWith('/maps/embed') || url.searchParams.get('output') === 'embed'))) throw new Error('Invalid Google Maps embed');
  }
  return next;
}

// Shared by builds and the live server. Start from repository defaults, NOT the
// last publication, so deleting a field/unpublishing cannot retain old CMS text.
export function applyPublished(defaults, documents, { requireComplete = true } = {}) {
  if (!Array.isArray(documents)) throw new Error('Invalid CMS response');
  const snapshot = structuredClone(defaults);
  const docs = documents.filter(doc => typeof doc?._id === 'string' && !/^(drafts|versions)\./.test(doc._id));
  const pageIds = [...pages.map(page => page.id), 'shared', 'notFound'];
  if (requireComplete) {
    const expected = pageIds.flatMap(id => locales.map(locale => `page-${id}-${locale}`)).concat('site-settings');
    if (expected.some(id => !docs.some(doc => doc._id === id))) throw new Error('Sanity initialization is incomplete. Seed the published page documents before deploying.');
  }
  const settings = docs.find(doc => doc._type === 'siteSettings' && doc._id === 'site-settings');
  if (settings) snapshot.settings = applySettings(snapshot.settings, settings);
  for (const doc of docs.filter(doc => doc._type === 'page')) {
    if (!locales.includes(doc.locale) || !pageIds.includes(doc.pageId)) throw new Error(`Invalid CMS page ${doc._id}`);
    if (doc._id !== `page-${doc.pageId}-${doc.locale}`) throw new Error(`Unexpected duplicate/unmanaged CMS document: ${doc._id}`);
    const target = snapshot.locales[doc.locale];
    for (const entry of doc.texts || []) {
      if (typeof entry.value !== 'string' || !entry.value.trim()) continue;
      if (entry.key.startsWith('i18n.')) setKnown(target.translations, entry.key.slice(5), entry.value);
      else if (Object.hasOwn(target.texts, entry.key)) target.texts[entry.key] = entry.value;
      else throw new Error(`Unknown content slot ${entry.key}; re-seed the CMS after a code update.`);
    }
    target.pages[doc.pageId] = { seo: doc.seo, updatedAt: doc._updatedAt };
    if (doc.pageId === 'conditions') target.conditions = validateConditions(doc.conditions);
    for (const image of doc.images || []) {
      if (![...mediaSlots.shared, ...(mediaSlots[doc.pageId] || [])].includes(image.key)) throw new Error(`Unknown image slot ${image.key}`);
      const value = image.image || image;
      if (!value.asset?.url) continue;
      const url = new URL(value.asset.url);
      if (url.hostname !== 'cdn.sanity.io' || url.protocol !== 'https:' || url.username || url.password) throw new Error('Invalid CMS asset origin');
      if (image.alt !== undefined && (typeof image.alt !== 'string' || image.alt.length > 250)) throw new Error('Invalid image alternative text');
      target.images[`${doc.pageId}:${image.key}`] = { src: `cms/${doc.locale}/${doc.pageId}/${image.key.replaceAll('/', '-')}`, slot: image.key, url: url.href, alt: image.alt, crop: value.crop };
    }
  }
  snapshot.revisions = Object.fromEntries(docs.map(doc => [doc._id, doc._rev || doc._updatedAt || '']));
  snapshot.source = 'sanity';
  return snapshot;
}
