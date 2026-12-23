// What the Rooms and the Jobs page share: this device's storage, the key of the private link, the encrypted files the cloud
// hunt leaves on GitHub, and the outbox of requests to the cloud's inboxes (public ntfy servers, named in the files).
import { keyFromText, newRequest, openFeed, sealRequest } from './core.js?v=4c480de816';
import { webUrl } from './dom.js?v=4c480de816';

const DATA_URL = 'https://raw.githubusercontent.com/midhunr7500/rooms/data/';
// Set by a deploy (scripts/stamp-build.mjs), the same in the html files.
const BUILD = '4c480de816';
const MAX_OUTBOX = 200;
export const REFRESH_MS = 5 * 60_000;

export const store = {
  get(name, fallback) {
    try {
      return JSON.parse(localStorage.getItem(`rooms.${name}`)) ?? fallback;
    } catch {
      return fallback;
    }
  },
  set(name, value) {
    localStorage.setItem(`rooms.${name}`, JSON.stringify(value));
  },
};

/** Whether the html is an older copy the browser kept: then it is asked for once more, under a new address. */
export function reloadIfOutdated() {
  const isCurrent = document.querySelector('meta[name="build"]')?.content === BUILD;
  if (isCurrent || new URLSearchParams(location.search).get('b') === BUILD) return false;
  location.replace(`${location.pathname}?b=${BUILD}${location.hash}`);
  return true;
}

/** The key of the private link. It stays in the address, so a bookmark or a home-screen icon made later still has it. */
export function readKey() {
  const fromLink = new URLSearchParams(location.hash.slice(1)).get('k');
  const text = keyFromText(fromLink) ? fromLink : store.get('key', null);
  const key = keyFromText(text);
  if (!key) return null;
  store.set('key', text);
  if (fromLink !== text) history.replaceState(null, '', `#k=${text}`);
  return key;
}

export class WrongKeyError extends Error {}

/** feed.bin or jobs.bin, opened. Throws WrongKeyError when the key does not open it, any other error when it did not arrive. */
export async function loadFile(key, name) {
  // raw.githubusercontent.com keeps a copy for 5 minutes; a new address every 5 minutes asks for a fresh one.
  const base = location.hostname === 'localhost' ? '' : DATA_URL;
  const response = await fetch(`${base}${name}?t=${Math.floor(Date.now() / REFRESH_MS)}`, { cache: 'no-store' });
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  try {
    return await openFeed(key, bytes, name);
  } catch {
    throw new WrongKeyError('This link does not open the listings. Open your private link again.');
  }
}

/** Requests waiting for the cloud, kept on this device under [name] until an inbox took them. onChange runs after each send. */
export function createOutbox({ name, getKey, getInboxes, onChange }) {
  let waiting = store.get(name, []);
  let sending = null;
  const keep = (next) => {
    waiting = next;
    store.set(name, next);
  };

  async function sendWaiting() {
    const inboxes = getInboxes().filter(webUrl);
    if (!inboxes.length) return;
    const tried = new Set();
    // Read from `waiting` each round: a request queued while another was being posted is sent by this run too.
    for (let request = waiting[0]; request; request = waiting.find((next) => !tried.has(next.id))) {
      const { id } = request;
      tried.add(id);
      const body = await sealRequest(getKey(), request);
      // Every inbox gets it (the cloud reads them all and takes a request once); one that took it is enough.
      const answers = await Promise.allSettled(inboxes.map((url) => fetch(url, { method: 'POST', body })));
      if (answers.some((answer) => answer.value?.ok)) keep(waiting.filter((other) => other.id !== id));
    }
    onChange();
  }

  /** Posts what waits, one run at a time; a request that could not be posted stays for the next try. */
  const send = () => {
    sending ??= sendWaiting().finally(() => {
      sending = null;
    });
    return sending;
  };
  return {
    send,
    count: () => waiting.length,
    queue(kind, fields) {
      keep([...waiting, newRequest(kind, fields)].slice(-MAX_OUTBOX));
      return send();
    },
  };
}
