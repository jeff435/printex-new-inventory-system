'use strict';
// Port of backend/app/admin_ai/images.py: find part photos and attach one.
//
// Search uses official image-search APIs only (Google Programmable Search when
// its key is set, then Wikimedia Commons and Openverse). The download is locked
// down: http(s) only, public addresses only, a size cap, a real-image check and
// a limited number of redirects.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const dns = require('dns');
const net = require('net');
const http = require('http');
const https = require('https');
const settings = require('../config');
const { putObject } = require('../lib/r2');
const { imageClass } = require('../lib/images');

const UA = 'PrintexInventory/1.0 (staff image lookup)';
const MAX_BYTES = 6 * 1024 * 1024;
const MAX_DIM = 1600;
const MAX_PIXELS = 90e6; // a tiny file can unpack to gigabytes

// ── Search ───────────────────────────────────────────────────────────────────
async function getJson(url, params) {
  const res = await fetch(`${url}?${new URLSearchParams(params)}`, {
    headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000),
  });
  return res.status === 200 ? res.json() : null;
}

async function google(q, n) {
  const { GOOGLE_SEARCH_API_KEY: key, GOOGLE_SEARCH_CX: cx } = settings;
  if (!key || !cx) return [];
  const data = await getJson('https://www.googleapis.com/customsearch/v1',
    { key, cx, q, searchType: 'image', num: Math.min(n, 10), safe: 'active' });
  return (data?.items || []).map((it) => ({
    url: it.link, thumbnail: it.image?.thumbnailLink || it.link, title: (it.title || '').slice(0, 90),
    page: it.image?.contextLink || it.displayLink || '', source: 'Google', license: 'check source site',
  }));
}

async function commons(q, n) {
  const data = await getJson('https://commons.wikimedia.org/w/api.php', {
    action: 'query', format: 'json', generator: 'search', gsrnamespace: 6, gsrsearch: `${q} filetype:bitmap`,
    gsrlimit: n, prop: 'imageinfo', iiprop: 'url|extmetadata|mime', iiurlwidth: 900,
  });
  const out = [];
  for (const page of Object.values(data?.query?.pages || {})) {
    const info = page.imageinfo?.[0] || {};
    if (!String(info.mime || '').startsWith('image/')) continue;
    out.push({
      url: info.thumburl || info.url, thumbnail: info.thumburl || info.url,
      title: (page.title || '').replace('File:', '').slice(0, 90), page: info.descriptionurl || '',
      source: 'Wikimedia Commons', license: info.extmetadata?.LicenseShortName?.value || 'see page',
    });
  }
  return out;
}

async function openverse(q, n) {
  const data = await getJson('https://api.openverse.org/v1/images/', { q, page_size: n });
  return (data?.results || []).map((it) => ({
    url: it.url, thumbnail: it.thumbnail || it.url, title: (it.title || '').slice(0, 90),
    page: it.foreign_landing_url || '', source: `Openverse/${it.source || ''}`,
    license: `${it.license || ''} ${it.license_version || ''}`.trim(),
  }));
}

// Most specific first, then fewer words, so an exact search that finds nothing
// still turns up the closest generic photos.
function broaden(query) {
  const all = query.split(/\s+/).filter(Boolean);
  const variants = [all.join(' ')];
  const plain = all.filter((w) => !/\d/.test(w) && !['x', 'mm', 'printing', 'press', 'spare', 'part'].includes(w.toLowerCase()));
  if (plain.length && !variants.includes(plain.join(' '))) variants.push(plain.join(' '));
  for (const n of [3, 2]) {
    const short = plain.slice(0, n).join(' ');
    if (plain.length > n && !variants.includes(short)) variants.push(short);
  }
  return variants.slice(0, 4);
}

// Candidate photos. Never throws: returns what it could find.
async function findImages(text, limit = 6) {
  const query = String(text || '').split(/\s+/).filter(Boolean).join(' ').slice(0, 160);
  if (!query) return { query, candidates: [], note: 'Give me a part name or number to search for.' };
  const found = [];
  const used = new Set();
  const seen = new Set();
  let tried = '';
  for (const q of broaden(query)) {
    tried = q;
    for (const [name, search] of [['Google', google], ['Wikimedia Commons', commons], ['Openverse', openverse]]) {
      let got = [];
      try {
        got = (await search(q, limit)).filter((c) => c.url && !seen.has(c.url));
      } catch { /* one source failing must not stop the rest */ }
      if (got.length) {
        used.add(name);
        for (const c of got) seen.add(c.url);
        found.push(...got);
      }
      if (found.length >= limit) break;
    }
    if (found.length) break;
  }
  let note = '';
  if (tried !== query && found.length) {
    note = `Nothing matched the exact search, so these are the closest photos for "${tried}" — they may show a similar item, not your exact part.`;
  }
  if (!settings.GOOGLE_SEARCH_API_KEY || !settings.GOOGLE_SEARCH_CX) {
    note = `${`${note} `.trimStart()}Only openly licensed sources are searched right now. For photos of exact part numbers from supplier `
      + 'sites, set GOOGLE_SEARCH_API_KEY and GOOGLE_SEARCH_CX (Programmable Search Engine with Image search on).';
  }
  if (!found.length) note = `${`${note} `.trimStart()}No photos found for that search — try the part's common name, or upload a photo.`;
  return { query, searched_as: tried, candidates: found.slice(0, limit), searched: [...used].sort(), note };
}

// ── Safe download ────────────────────────────────────────────────────────────
class ImageFetchError extends Error {}

const privateRanges = new net.BlockList();
for (const [address, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) privateRanges.addSubnet(address, bits, 'ipv4');

// Of IPv6, only ordinary global addresses count as public.
const globalV6 = new net.BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
const specialV6 = new net.BlockList();
for (const [address, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) {
  specialV6.addSubnet(address, bits, 'ipv6');
}

function isPublicAddress(address) {
  const kind = net.isIP(address);
  if (kind === 4) return !privateRanges.check(address, 'ipv4');
  return kind === 6 && globalV6.check(address, 'ipv6') && !specialV6.check(address, 'ipv6');
}

// Used for the connection itself, so a name cannot change address in between.
function publicLookup(hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error);
    if (!addresses.length || !addresses.every((a) => isPublicAddress(a.address))) {
      return callback(new ImageFetchError("That address isn't a public website, so I won't fetch it."));
    }
    return options.all ? callback(null, addresses) : callback(null, addresses[0].address, addresses[0].family);
  });
}

async function hostIsPublic(host) {
  try {
    const addresses = await dns.promises.lookup(host, { all: true });
    return addresses.length > 0 && addresses.every((a) => isPublicAddress(a.address));
  } catch {
    return false;
  }
}

// One request: resolves {redirect} or {body}.
const download = (url) => new Promise((resolve, reject) => {
  const fail = (e) => reject(e instanceof ImageFetchError ? e : new ImageFetchError("I couldn't download that image."));
  const request = (url.protocol === 'https:' ? https : http).get(url, {
    lookup: publicLookup, headers: { 'User-Agent': UA }, timeout: 15000, signal: AbortSignal.timeout(60000),
  }, (res) => {
    const stop = (error) => { res.destroy(); reject(error); };
    if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
      res.destroy();
      return resolve({ redirect: res.headers.location });
    }
    if (res.statusCode !== 200) return stop(new ImageFetchError(`The image server answered ${res.statusCode}.`));
    if (!String(res.headers['content-type'] || '').toLowerCase().startsWith('image/')) {
      return stop(new ImageFetchError("That link isn't an image file."));
    }
    const chunks = [];
    let size = 0;
    res.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BYTES) stop(new ImageFetchError('That image is larger than 6 MB.'));
      else chunks.push(chunk);
    });
    res.on('end', () => resolve({ body: Buffer.concat(chunks) }));
    return res.on('error', fail);
  });
  request.on('timeout', () => request.destroy());
  request.on('error', fail);
});

async function fetchImageBytes(link) {
  let current = String(link || '');
  for (let hop = 0; hop < 4; hop += 1) {
    let url;
    try {
      url = new URL(current);
    } catch {
      url = null;
    }
    if (!url || !['http:', 'https:'].includes(url.protocol) || !url.hostname) {
      throw new ImageFetchError('Only http(s) image links are allowed.');
    }
    if (!await hostIsPublic(url.hostname.replace(/^\[|\]$/g, ''))) {
      throw new ImageFetchError("That address isn't a public website, so I won't fetch it.");
    }
    const answer = await download(url);
    if (answer.body) return answer.body;
    current = new URL(answer.redirect, url).href;
  }
  throw new ImageFetchError('Too many redirects.');
}

// Width x height from the file's header, or 0 when it is not a type we accept.
function pixelCount(raw) {
  if (raw.length > 24 && raw.readUInt32BE(0) === 0x89504e47) return raw.readUInt32BE(16) * raw.readUInt32BE(20);
  if (raw.length > 10 && raw.toString('latin1', 0, 3) === 'GIF') return raw.readUInt16LE(6) * raw.readUInt16LE(8);
  if (raw.length > 30 && raw.toString('latin1', 0, 4) === 'RIFF' && raw.toString('latin1', 8, 12) === 'WEBP') {
    const chunk = raw.toString('latin1', 12, 16);
    if (chunk === 'VP8X') return (raw.readUIntLE(24, 3) + 1) * (raw.readUIntLE(27, 3) + 1);
    if (chunk === 'VP8L') return ((raw.readUInt32LE(21) & 0x3fff) + 1) * (((raw.readUInt32LE(21) >>> 14) & 0x3fff) + 1);
    return (raw.readUInt16LE(26) & 0x3fff) * (raw.readUInt16LE(28) & 0x3fff);
  }
  return raw.length > 4 && raw.readUInt16BE(0) === 0xffd8 ? 1 : 0; // the JPEG reader has its own limit
}

// Check, re-encode as JPEG and store like a staff upload. Returns the address.
async function storeImage(raw, folder = 'products') {
  const bad = () => new ImageFetchError("That file isn't a valid image.");
  const pixels = pixelCount(raw);
  if (!pixels || pixels > MAX_PIXELS) throw bad();
  const Image = await imageClass();
  let image;
  try {
    image = await Image.read(raw);
  } catch {
    throw bad();
  }
  if (Math.min(image.width, image.height) < 200) throw new ImageFetchError('That image is too small to be useful (under 200 px).');
  if (Math.max(image.width, image.height) > MAX_DIM) image.scaleToFit({ w: MAX_DIM, h: MAX_DIM });
  const data = await image.getBuffer('image/jpeg', { quality: 86 });
  const key = `${folder}/${crypto.randomUUID()}.jpg`;

  if (!(settings.R2_ACCOUNT_ID && settings.R2_ACCESS_KEY_ID && settings.R2_SECRET_ACCESS_KEY)) {
    const target = path.join(settings.MEDIA_DIR, key);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
    return `/media/${key}`;
  }
  await putObject(settings, key, data, { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=31536000, immutable' });
  return `${settings.R2_PUBLIC_URL.replace(/\/+$/, '')}/${key}`;
}

// Search words for a part: its number first (most specific), then the name.
const cleanPartQuery = (name, partNumber) => [partNumber, String(name || '').replace(/\s+/g, ' ').trim()]
  .filter(Boolean).join(' ');

module.exports = { findImages, fetchImageBytes, storeImage, cleanPartQuery, ImageFetchError, isPublicAddress };
