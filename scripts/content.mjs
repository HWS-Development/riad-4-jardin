import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { parse } from '@babel/parser';
import { resources } from '../src/i18n.js';
import { site } from '../src/site/config.js';
import { locales } from '../src/site/routes.js';
import { cms } from '../src/site/cms.js';
import { validateConditions } from '../src/site/conditions.js';
import { applyPublished, publishedQuery } from '../src/site/published-content.js';
export { applySettings, setKnown } from '../src/site/published-content.js';

export const generated = new URL('../src/generated/', import.meta.url);
export const apiVersion = cms.apiVersion;
export function loadEnv() { try { process.loadEnvFile('.env'); } catch (error) { if (error.code !== 'ENOENT') throw error; } }

function walk(node, visit) {
  if (!node || typeof node !== 'object') return;
  visit(node);
  for (const [key, child] of Object.entries(node)) {
    if (key === 'loc') continue;
    if (Array.isArray(child)) child.forEach(value => walk(value, visit));
    else if (child && typeof child === 'object') walk(child, visit);
  }
}

export async function textDefaults() {
  const result = { fr: {}, en: {} };
  for (const dir of ['pages', 'components']) {
    for (const file of await readdir(new URL(`../src/${dir}/`, import.meta.url))) {
      if (!file.endsWith('.jsx')) continue;
      const ast = parse(await readFile(new URL(`../src/${dir}/${file}`, import.meta.url), 'utf8'), { sourceType: 'module', plugins: ['jsx'] });
      walk(ast, node => {
        if (node.type !== 'CallExpression' || node.callee.name !== 'copy') return;
        const [key, fr, en] = node.arguments;
        if (![key, fr, en].every(value => value?.type === 'StringLiteral')) throw new Error(`Editorial copy requires three literal strings in ${file}`);
        for (const [locale, value] of [['fr', fr.value], ['en', en.value]]) {
          if (result[locale][key.value] && result[locale][key.value] !== value) throw new Error(`Duplicate copy key ${key.value}`);
          result[locale][key.value] = value;
        }
      });
    }
  }
  return result;
}

export async function translationSlots() {
  const keys = new Set();
  for (const dir of ['pages', 'components']) for (const file of await readdir(new URL(`../src/${dir}/`, import.meta.url))) {
    if (!file.endsWith('.jsx')) continue;
    const ast = parse(await readFile(new URL(`../src/${dir}/${file}`, import.meta.url), 'utf8'), { sourceType: 'module', plugins: ['jsx'] });
    walk(ast, node => {
      if (node.type === 'CallExpression' && node.callee.name === 't' && node.arguments[0]?.type === 'StringLiteral') keys.add(node.arguments[0].value);
    });
  }
  return keys;
}

export function flatten(object, prefix = '', output = {}) {
  for (const [key, value] of Object.entries(object)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'object' && value !== null) flatten(value, path, output);
    else output[path] = value;
  }
  return output;
}

export async function syncContent() {
  loadEnv();
  const defaults = await textDefaults();
  let snapshot = { settings: { ...site }, locales: {}, source: 'repository' };
  for (const locale of locales) snapshot.locales[locale] = {
    translations: structuredClone(resources[locale].translation), texts: defaults[locale], pages: {}, images: {},
    conditions: validateConditions(JSON.parse(await readFile(new URL(`../content/booking-conditions.${locale}.json`, import.meta.url), 'utf8'))),
  };
  await mkdir(generated, { recursive: true });
  await writeFile(new URL('defaults.json', generated), JSON.stringify(snapshot));
  const projectId = (process.env.CONTENT_SOURCE || 'sanity') === 'sanity' ? (process.env.SANITY_PROJECT_ID || cms.projectId) : undefined;
  if (!projectId && process.env.REQUIRE_SANITY === 'true') throw new Error('Sanity is required for this build. Set SANITY_PROJECT_ID and SANITY_DATASET.');
  if (projectId) {
    if (!/^[a-z0-9-]+$/.test(projectId)) throw new Error('Invalid Sanity project ID');
    const dataset = process.env.SANITY_DATASET || cms.dataset;
    if (!/^[a-z0-9_-]+$/.test(dataset)) throw new Error('Invalid Sanity dataset');
    const response = await fetch(`https://${projectId}.api.sanity.io/v${apiVersion}/data/query/${dataset}?perspective=published&query=${encodeURIComponent(publishedQuery)}`, { signal: AbortSignal.timeout(20000), cache: 'no-store' });
    if (!response.ok) throw new Error(`Sanity content unavailable (${response.status}); refusing to publish stale content.`);
    const { result } = await response.json();
    snapshot = applyPublished(snapshot, result, { requireComplete: process.env.REQUIRE_SANITY !== 'false' });
  }
  await mkdir(generated, { recursive: true });
  await writeFile(new URL('content.json', generated), JSON.stringify(snapshot));
  console.log(`Content: ${snapshot.source}; ${Object.keys(defaults.fr).length} editable FR/EN text slots.`);
  return snapshot;
}

if (process.argv[1] && import.meta.url === new URL(process.argv[1], 'file:').href) await syncContent();
