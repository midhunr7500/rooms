// The rooms website's logic with no page in it, so `node --test` runs it (tests/web-rooms.test.mjs): the cloud's file format
// (see src/rooms/relay/crypto.mjs), the requests its inbox reads, filters, sorting and town suggestions.

const FILE_VERSION = 1;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const FEED_PATH = 'feed.bin';
const REQUEST_VERSION = 1;
const ALL_TYPES = ['wg', 'single', 'apartment', 'student'];
// A status the cloud has not shown after this long was refused or lost: the feed counts again.
const PENDING_MAX_AGE_MS = 6 * 3_600_000;

const utf8 = new TextEncoder();

// ---- the file format: 0x01 | nonce (12) | ciphertext | tag (16), the file's path as associated data ----

/** The 32 key bytes of a key written as base64url without padding (43 characters), or null. */
export function keyFromText(text) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(text)) return null;
  const binary = atob(`${text.replace(/-/g, '+').replace(/_/g, '/')}=`);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

const aesKey = (key, usage) => crypto.subtle.importKey('raw', key, 'AES-GCM', false, [usage]);
const gcm = (nonce, path) => ({ name: 'AES-GCM', iv: nonce, additionalData: utf8.encode(path) });

async function decryptFile(key, path, bytes) {
  if (bytes.length < 1 + NONCE_BYTES + TAG_BYTES || bytes[0] !== FILE_VERSION) throw new Error('Not a file of the room hunter');
  const nonce = bytes.subarray(1, 1 + NONCE_BYTES);
  return new Uint8Array(await crypto.subtle.decrypt(gcm(nonce, path), await aesKey(key, 'decrypt'), bytes.subarray(1 + NONCE_BYTES)));
}

async function encryptFile(key, path, plain) {
  const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
  const sealed = new Uint8Array(await crypto.subtle.encrypt(gcm(nonce, path), await aesKey(key, 'encrypt'), plain));
  const file = new Uint8Array(1 + NONCE_BYTES + sealed.length);
  file[0] = FILE_VERSION;
  file.set(nonce, 1);
  file.set(sealed, 1 + NONCE_BYTES);
  return file;
}

async function gunzip(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** The feed in an encrypted feed file ([path]: feed.bin or jobs.bin). Rejects when the key is not the one it was written with. */
export async function openFeed(key, bytes, path = FEED_PATH) {
  const plain = await decryptFile(key, path, bytes);
  const isGzip = plain.length > 1 && plain[0] === 0x1f && plain[1] === 0x8b;
  return JSON.parse(new TextDecoder().decode(isGzip ? await gunzip(plain) : plain));
}

// ---- requests to the cloud (src/rooms/relay/inbox.mjs reads them) ----

export function newRequest(kind, fields, { now = Date.now(), id = crypto.randomUUID() } = {}) {
  return { v: REQUEST_VERSION, id, kind, createdAt: now, ...fields };
}

/** The body to POST to the inbox topic: { id, file }, the request encrypted for its inbox path. */
export async function sealRequest(key, request) {
  const file = await encryptFile(key, `inbox/${request.id}.bin`, utf8.encode(JSON.stringify(request)));
  return JSON.stringify({ id: request.id, file: btoa(String.fromCharCode(...file)) });
}

/** The search to save for another town: the options of [current] stay, the cloud looks the town up itself. */
export function searchRequest(current, { town, radiusKm }) {
  const { areas: _areas, ...options } = current ?? {};
  return { types: ALL_TYPES, ...options, center: { query: town }, radiusKm };
}

/** The towns the cloud hunts around: the centre first, then the extra areas; each { query, label, lat, lng }. */
export const huntedTowns = (search) => (search ? [search.center, ...(search.areas ?? [])].filter((town) => town?.label) : []);

/** The search to save with [names] as the extra areas: centre, radius and the other options stay, names only are sent. */
export function areasRequest(current, names) {
  return { ...current, center: { query: current.center.query ?? current.center.label }, areas: names.map((query) => ({ query })) };
}

// ---- towns ----

export const fold = (text) => String(text ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ß/g, 'ss');
// "Muenchen", "Munchen" and "München" meet here.
const townKey = (text) => fold(text).replace(/([aou])e/g, '$1');

/** Up to [limit] of [towns] for what was typed: names that start with it first, then names that contain it. */
export function suggestTowns(towns, typed, limit = 8) {
  const query = townKey(typed.trim());
  if (!query) return [];
  const starts = [];
  const contains = [];
  for (const town of towns) {
    const key = townKey(town);
    if (key.startsWith(query)) starts.push(town);
    else if (key.includes(query)) contains.push(town);
  }
  return [...starts, ...contains].slice(0, limit);
}

// ---- listings ----

export const rentOf = (listing) => listing.rentWarm ?? listing.rentCold ?? null;

const EARTH_KM = 6371;
const radians = (degrees) => (degrees * Math.PI) / 180;

/** Straight-line km from [from] to the listing, or null when the listing has no place. */
export function kmFrom(from, listing) {
  if (!Number.isFinite(listing.lat) || !Number.isFinite(listing.lng)) return null;
  const dLat = radians(listing.lat - from.lat);
  const dLng = radians(listing.lng - from.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(radians(from.lat)) * Math.cos(radians(listing.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.sqrt(h));
}
export const perM2 = (listing) => (rentOf(listing) != null && listing.sizeM2 ? rentOf(listing) / listing.sizeM2 : null);

/** The rooms the tenant gets: a WG room is 1 whatever the flat has; a flat that does not say is unknown (null). */
export function roomsOf(listing) {
  if (listing.type === 'wg') return 1;
  return listing.rooms ?? (listing.type === 'apartment' ? null : 1);
}

// The choice a listing falls under: 1, 2, 3 or 4 (four and more); 1.5 rooms count as 1. null when unknown, which no
// choice matches: somebody who asks for 3 rooms does not want to wade through flats that may have any number.
function roomsChip(listing) {
  const rooms = roomsOf(listing);
  return rooms == null ? null : Math.min(4, Math.max(1, Math.floor(rooms)));
}

const TABS = {
  browse: (l) => l.status === 'new' && !l.gone,
  saved: (l) => l.status === 'interested',
  contacted: (l) => l.status === 'contacted' || l.status === 'viewing',
  hidden: (l) => l.status === 'hidden' || l.status === 'rejected',
};

/** How many listings each tab holds. */
export const tabCounts = (listings) => Object.fromEntries(Object.entries(TABS).map(([tab, has]) => [tab, listings.filter(has).length]));

const unknownLast = (pick) => (a, b) => {
  const left = pick(a) ?? Infinity;
  const right = pick(b) ?? Infinity;
  return left === right ? 0 : left - right;
};

const SORTS = {
  newest: (a, b) => b.firstSeen - a.firstSeen,
  rent: unknownLast(rentOf),
  km: unknownLast((l) => l.distance),
  size: (a, b) => (b.sizeM2 ?? -1) - (a.sizeM2 ?? -1),
  perM2: unknownLast(perM2),
};

/**
 * The listings of filter.tab that fit the filter, sorted. A listing that does not state its rent, size or that it is
 * furnished is left out while that is asked for; most ads give no move-in date, so those stay. An empty list of types or sources means all of them. filter.near ({ lat, lng,
 * radiusKm }, one of the hunted towns) keeps what lies within its radius, and distance is then measured from it; a
 * listing without a place cannot be said to be near it and is left out.
 */
export function applyFilter(listings, filter) {
  const words = fold(filter.text).split(/\s+/).filter(Boolean);
  const inTab = TABS[filter.tab] ?? TABS.browse;
  const { near } = filter;
  const placed = listings.map((l) => ({ ...l, distance: near ? kmFrom(near, l) : l.km ?? null }));
  const fits = (l) => {
    if (!inTab(l)) return false;
    if (near && (l.distance == null || l.distance > near.radiusKm)) return false;
    if (filter.types?.length && !filter.types.includes(l.type)) return false;
    if (filter.sources?.length && !filter.sources.includes(l.source)) return false;
    const rent = rentOf(l);
    if (filter.maxRent && !(rent != null && rent <= filter.maxRent)) return false;
    if (filter.minSize && !(l.sizeM2 >= filter.minSize)) return false;
    if (filter.maxKm && l.distance != null && l.distance > filter.maxKm) return false;
    if (filter.rooms?.length && !filter.rooms.includes(roomsChip(l))) return false;
    if (filter.newSince != null && !(l.firstSeen > filter.newSince)) return false;
    if (filter.furnished === 'yes' && l.furnished !== true) return false;
    if (filter.furnished === 'no' && l.furnished === true) return false;
    if (filter.hideSuspicious && l.scamFlags?.length) return false;
    if (filter.moveInBy && l.availableFrom && l.availableFrom > filter.moveInBy) return false;
    if (!words.length) return true;
    const text = fold([l.title, l.titleEn, l.description, l.descriptionEn, l.district, l.city, l.postcode].join(' '));
    return words.every((word) => text.includes(word));
  };
  return placed.filter(fits).sort(SORTS[filter.sort] ?? SORTS.newest);
}

/**
 * [listings] with the statuses changed on this device laid over them, and the changes still waiting for the cloud: one
 * the feed already shows is done, one older than 6 hours was refused or lost.
 */
export function overlayPending(listings, pending, now) {
  const shown = new Map(listings.map((l) => [l.id, l.status]));
  const waiting = Object.fromEntries(Object.entries(pending)
    .filter(([id, change]) => now - change.at <= PENDING_MAX_AGE_MS && shown.get(id) !== change.status));
  return { listings: listings.map((l) => (waiting[l.id] ? { ...l, status: waiting[l.id].status } : l)), pending: waiting };
}

export function medianRent(listings) {
  const rents = listings.map(rentOf).filter((rent) => rent != null).sort((a, b) => a - b);
  if (!rents.length) return null;
  const middle = rents.length >> 1;
  return rents.length % 2 ? rents[middle] : Math.round((rents[middle - 1] + rents[middle]) / 2);
}

/** "4 min", "3 h", "3 d". */
export function ageText(ms) {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h`;
  return `${Math.round(minutes / 1440)} d`;
}
