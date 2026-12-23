// The rooms page: loads the encrypted feed that the cloud hunt leaves on GitHub, opens it with the key from the private link
// (#k=…, kept on this device) and shows the listings as a list or on a map. Status changes and changes to the hunted towns
// go to the cloud's inboxes (the feed names them: public ntfy servers that take a post from a web page), encrypted with the
// same key. Cards are drawn in cards.js, the map in map.js; the logic that has tests is in core.js.
import {
  ageText, applyFilter, areasRequest, huntedTowns, medianRent, overlayPending, suggestTowns, tabCounts,
} from './core.js?v=4c480de816';
import { createOutbox, loadFile, readKey, REFRESH_MS, reloadIfOutdated, store, WrongKeyError } from './cloud.js?v=4c480de816';
import { safeCard, spot, titleOf, TYPE_NAMES } from './cards.js?v=4c480de816';
import { $, h, icon, shortDate, webUrl } from './dom.js?v=4c480de816';
import { drawMap } from './map.js?v=4c480de816';

const PAGE_SIZE = 30;
const FEED_LATE_MS = 3 * 3_600_000;
const SEARCH_NOTE_MAX_AGE_MS = 24 * 3_600_000;
const MAX_AREAS = 4;
const TOAST_MS = 5000;
const TOP_BUTTON_AFTER_PX = 1400;
// The far end of these sliders means "any".
const RENT_ANY = 2000;
const KM_ANY = 50;
const TAB_NAMES = { browse: 'Browse', saved: 'Saved', contacted: 'Contacted', hidden: 'Hidden' };
const ROOM_CHOICES = [[1, '1'], [2, '2'], [3, '3'], [4, '4+']];
const FURNISHED = [['any', 'Either'], ['yes', 'Furnished'], ['no', 'Unfurnished']];
const SAID = { interested: 'Saved', contacted: 'Marked as contacted', hidden: 'Hidden', new: 'Back in the list' };
const DEFAULT_FILTER = {
  tab: 'browse', sort: 'newest', text: '', types: [], sources: [], maxRent: null, minSize: null, maxKm: null, rooms: [],
  furnished: 'any', moveInBy: '', hideSuspicious: false, onlyNew: false, nearTown: null, nearKm: null,
};

const state = {
  key: null,
  feed: null,
  listings: [],
  towns: [],
  filter: { ...DEFAULT_FILTER, ...store.get('filter', {}) },
  view: store.get('view', 'list'),
  pending: store.get('pending', {}),
  notes: store.get('notes', {}),
  areaWanted: store.get('area', null),
  seenUntil: store.get('seen', null),
  shown: PAGE_SIZE,
  animate: true,
  expanded: new Set(),
  original: new Set(),
};

const clock = (ms) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const toggled = (list, item) => (list.includes(item) ? list.filter((other) => other !== item) : [...list, item]);
const isNewListing = (l) => l.status === 'new' && !l.gone && l.firstSeen > state.seenUntil;

function toggleIn(set, id) {
  if (set.has(id)) set.delete(id);
  else set.add(id);
}

function notice(text, isProblem = false) {
  $('notice').textContent = text ?? '';
  $('notice').hidden = !text;
  $('notice').classList.toggle('problem', isProblem);
}

let toastTimer = null;

/** A line at the bottom for 5 seconds; with [undo] it offers to take the change back. */
function toast(text, undo = null) {
  $('toast-text').textContent = text;
  $('toast-undo').hidden = !undo;
  $('toast-undo').onclick = undo && (() => {
    $('toast').hidden = true;
    undo();
  });
  $('toast').hidden = false;
  $('top').hidden = true;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    $('toast').hidden = true;
  }, TOAST_MS);
}

// ---- the key and the feed ----

async function refresh() {
  if (!state.key) return;
  $('refresh').disabled = true;
  try {
    state.feed = await loadFile(state.key, 'feed.bin');
    if (state.seenUntil == null) state.seenUntil = state.feed.now;
    notice(null);
    fillArea();
    drawLimits();
    await outbox.send();
  } catch (error) {
    if (error instanceof WrongKeyError) notice(error.message, true);
    else notice(`Can't load the listings right now (${error.message}).${state.feed ? ' Showing the ones loaded before.' : ''}`, true);
  } finally {
    $('refresh').disabled = false;
    render();
  }
}

/** The refreshes nobody asked for wait while a note is being typed: redrawing the list would take the cursor away. */
function refreshUnlessTyping() {
  if (!document.activeElement?.classList.contains('note') && !$('sheet').open) refresh();
}

// ---- requests to the cloud ----

const outbox = createOutbox({
  name: 'outbox', getKey: () => state.key, getInboxes: () => state.feed?.web?.inboxes ?? [], onChange: () => drawStatus(),
});
const { queue } = outbox;

/** Shows at once, tells the cloud, and offers to take it back. */
function setStatus(listing, status, isUndo = false) {
  const before = listing.status;
  state.pending = { ...state.pending, [listing.id]: { status, at: Date.now() } };
  store.set('pending', state.pending);
  queue('status', { listingId: listing.id, status });
  render();
  toast(isUndo ? 'Undone' : SAID[status] ?? 'Changed', isUndo ? null : () => setStatus({ ...listing, status }, before, true));
}

// ---- the towns ----

const sameTown = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();
const hunted = () => huntedTowns(state.feed?.search);
const huntedNamed = (name) => hunted().find((town) => sameTown(town.label, name) || sameTown(town.query, name));

/** The hunted town the list is narrowed to, as applyFilter's `near`, or null for all of them. */
function nearFilter() {
  const town = state.filter.nearTown && huntedNamed(state.filter.nearTown);
  return town ? { lat: town.lat, lng: town.lng, radiusKm: state.filter.nearKm ?? state.feed.search.radiusKm } : null;
}

function chip(label, isOn, onToggle) {
  return h('button', { type: 'button', class: 'chip', 'aria-pressed': String(isOn), onclick: onToggle }, label);
}

/** Replaces the chips of a row that scrolls sideways without throwing the row back to its start. */
function fillRow(row, chips) {
  const left = row.scrollLeft;
  row.replaceChildren(...chips.filter(Boolean));
  row.scrollLeft = left;
}

function fillArea() {
  const search = state.feed?.search;
  const wanted = state.areaWanted;
  if (wanted && (huntedNamed(wanted.town) || Date.now() - wanted.at > SEARCH_NOTE_MAX_AGE_MS)) {
    state.areaWanted = null;
    store.set('area', null);
  }
  // A town that left the hunt cannot narrow the list any more.
  if (state.filter.nearTown && search && !huntedNamed(state.filter.nearTown)) state.filter = { ...state.filter, nearTown: null };
  if (document.activeElement !== $('town')) $('town').value = '';
  const radius = String(state.filter.nearKm ?? search?.radiusKm ?? 10);
  // A radius saved in the app that is not one of the choices here becomes one.
  if (![...$('radius').options].some((option) => option.value === radius)) $('radius').add(new Option(`${radius} km`, radius));
  $('radius').value = radius;
  $('area-note').hidden = !state.areaWanted;
  if (state.areaWanted) {
    $('area-note').textContent = `${state.areaWanted.town} is added to the hunt. Its listings arrive with the next run: in about 10 minutes `
      + 'while your laptop is on, otherwise within 2 hours.';
  }
  drawPlaces();
}

/** One chip per hunted town (switching is instant: their listings are already here); × drops an extra one from the hunt. */
function drawPlaces() {
  const pick = (name) => {
    setFilter({ nearTown: name });
    drawPlaces();
  };
  const remove = (town) => {
    if (!confirm(`Stop hunting around ${town.label}? Its listings that you did not save or contact go.`)) return;
    const others = (state.feed.search.areas ?? []).filter((area) => area !== town).map((area) => area.query ?? area.label);
    queue('search', { search: areasRequest(state.feed.search, others) });
    if (sameTown(state.filter.nearTown, town.label)) pick(null);
    toast(`${town.label} leaves the hunt with the next run`);
  };
  fillRow($('places'), [
    chip('All towns', !state.filter.nearTown, () => pick(null)),
    ...hunted().map((town, index) => h('span', { class: 'place' },
      chip(town.label, sameTown(state.filter.nearTown, town.label), () => pick(town.label)),
      index > 0 && h('button', { type: 'button', class: 'remove', 'aria-label': `Stop hunting around ${town.label}`, onclick: () => remove(town) }, icon('x')))),
  ]);
}

/** What the cloud hunt itself leaves out (set in the app or here); the filters only narrow what it found. */
function limitsOf(search) {
  if (!search) return [];
  return [
    search.maxRent && `rent up to ${search.maxRent} €`,
    search.minSize && `from ${search.minSize} m²`,
    search.furnished === 'yes' && 'furnished only',
    search.furnished === 'no' && 'unfurnished only',
    search.availableFrom && `free from ${shortDate(search.availableFrom)}`,
    search.duration === 'unlimited' && 'no temporary lets',
    search.duration === 'temporary' && 'temporary lets only',
    search.wgGender === 'female' && 'female-only WGs',
    search.wgGender === 'male' && 'male-only WGs',
    search.excludeWords?.length && `not with: ${search.excludeWords.join(', ')}`,
  ].filter(Boolean);
}

function drawLimits() {
  const search = state.feed?.search;
  const limits = limitsOf(search);
  $('limits').hidden = !limits.length;
  if (!limits.length) return;
  const remove = () => {
    if (!confirm('Let the cloud hunt without these limits? You can still filter the list.')) return;
    const areas = (search.areas ?? []).map((area) => ({ query: area.query ?? area.label }));
    queue('search', { search: { types: search.types, center: { query: search.center.query }, radiusKm: search.radiusKm, ...(areas.length ? { areas } : {}) } });
    $('limits').textContent = 'The cloud drops its limits on the next run.';
  };
  $('limits').replaceChildren(`The hunt itself only keeps: ${limits.join(' · ')}. `,
    h('button', { type: 'button', class: 'text-button', onclick: remove }, 'Remove these limits'));
}

function showSuggestions() {
  const names = suggestTowns(state.towns, $('town').value);
  $('suggest').replaceChildren(...names.map((name) => h('li', { role: 'option' }, h('button', { type: 'button', onclick: () => pickTown(name) }, name))));
  $('suggest').hidden = !names.length;
  $('town').setAttribute('aria-expanded', String(names.length > 0));
}

function pickTown(name) {
  $('town').value = name;
  $('suggest').hidden = true;
  $('town').setAttribute('aria-expanded', 'false');
}

/** A hunted town: show its listings at once. Another town: add it to the hunt. No town: the radius alone changed. */
function searchHere(event) {
  event.preventDefault();
  const typed = $('town').value.trim();
  const nearKm = Number($('radius').value);
  if (!typed) {
    setFilter({ nearKm });
    return fillArea();
  }
  const town = huntedNamed(typed)?.label ?? state.towns.find((name) => sameTown(name, typed)) ?? suggestTowns(state.towns, typed, 1)[0];
  if (!town) return notice('Pick a town from the suggestions: the hunt covers Munich and the towns around it.', true);
  pickTown(town);
  notice(null);
  if (huntedNamed(town)) {
    setFilter({ nearTown: huntedNamed(town).label, nearKm });
    return fillArea();
  }
  const current = state.feed?.search;
  if (!current) return notice('The listings are not loaded yet; try again in a moment.', true);
  const areas = current.areas ?? [];
  if (areas.length >= MAX_AREAS) return notice(`The hunt covers ${MAX_AREAS + 1} towns at most. Remove one with its × first.`, true);
  if (!confirm(`Add ${town} to the hunt? Its listings arrive with the next run.`)) return undefined;
  state.areaWanted = { town, at: Date.now() };
  store.set('area', state.areaWanted);
  queue('search', { search: areasRequest(current, [...areas.map((area) => area.query ?? area.label), town]) });
  return fillArea();
}

// ---- filters ----

function setFilter(change) {
  if ('tab' in change || 'nearTown' in change) state.animate = true;
  state.filter = { ...state.filter, ...change };
  state.shown = PAGE_SIZE;
  store.set('filter', state.filter);
  render();
}

const currentFilter = () => ({ ...state.filter, near: nearFilter(), newSince: state.filter.onlyNew ? state.seenUntil : null });

/** The filters of the sheet that are set, each as [label, what removes it]. */
function activeChips() {
  const f = state.filter;
  return [
    f.maxRent && [`up to ${f.maxRent} €`, { maxRent: null }],
    f.minSize && [`from ${f.minSize} m²`, { minSize: null }],
    f.maxKm && [`within ${f.maxKm} km`, { maxKm: null }],
    f.rooms.length && [`${[...f.rooms].sort().map((n) => (n === 4 ? '4+' : n)).join(', ')} ${f.rooms.length === 1 && f.rooms[0] === 1 ? 'room' : 'rooms'}`, { rooms: [] }],
    f.furnished !== 'any' && [f.furnished === 'yes' ? 'furnished' : 'unfurnished', { furnished: 'any' }],
    f.moveInBy && [`free by ${shortDate(f.moveInBy)}`, { moveInBy: '' }],
    f.hideSuspicious && ['no suspicious ads', { hideSuspicious: false }],
    f.sources.length && [plural(f.sources.length, 'website'), { sources: [] }],
  ].filter(Boolean);
}

/** The sheet's controls as the filter has them. */
function syncSheet() {
  const { filter } = state;
  const inSheet = (change) => () => {
    setFilter(change);
    syncSheet();
  };
  $('rent').value = filter.maxRent ?? RENT_ANY;
  $('rent-out').textContent = filter.maxRent ? `${filter.maxRent} €` : 'any';
  $('size').value = filter.minSize ?? 0;
  $('size-out').textContent = filter.minSize ? `${filter.minSize} m²` : 'any';
  $('km').value = filter.maxKm ?? KM_ANY;
  $('km-out').textContent = filter.maxKm ? `${filter.maxKm} km` : 'any';
  $('rooms').replaceChildren(...ROOM_CHOICES.map(([rooms, label]) => chip(label, filter.rooms.includes(rooms), inSheet({ rooms: toggled(filter.rooms, rooms) }))));
  $('furnished').replaceChildren(...FURNISHED.map(([value, label]) => chip(label, filter.furnished === value, inSheet({ furnished: value }))));
  $('move-in').value = filter.moveInBy;
  $('suspicious').checked = filter.hideSuspicious;
  $('sites').replaceChildren(...(state.feed?.sources ?? []).map((source) => chip(source.name, filter.sources.includes(source.id), inSheet({ sources: toggled(filter.sources, source.id) }))));
}

function bindSheet() {
  const live = (id, read) => $(id).addEventListener('input', () => {
    setFilter(read(Number($(id).value)));
    syncSheet();
  });
  // "input", not "change": the list follows the thumb while it moves, and a phone needs no tap elsewhere to apply it.
  live('rent', (value) => ({ maxRent: value >= RENT_ANY ? null : value }));
  live('size', (value) => ({ minSize: value || null }));
  live('km', (value) => ({ maxKm: value >= KM_ANY ? null : value }));
  $('move-in').addEventListener('input', () => setFilter({ moveInBy: $('move-in').value }));
  $('suspicious').addEventListener('change', () => setFilter({ hideSuspicious: $('suspicious').checked }));
  $('reset').addEventListener('click', () => {
    const { tab, sort, nearTown, nearKm } = state.filter;
    $('text').value = '';
    setFilter({ ...DEFAULT_FILTER, tab, sort, nearTown, nearKm });
    syncSheet();
  });
  $('apply').addEventListener('click', () => $('sheet').close());
  $('close-sheet').addEventListener('click', () => $('sheet').close());
}

function openSheet() {
  syncSheet();
  $('sheet').showModal();
}

// ---- drawing ----

function drawStatus() {
  const { feed } = state;
  if (!feed) return;
  const at = feed.relay?.publishedAt ?? feed.now;
  const age = Date.now() - at;
  const sources = feed.sources ?? [];
  const working = sources.filter((source) => source.state === 'ok').length;
  const fresh = state.listings.filter(isNewListing).length;
  $('status').replaceChildren(...[
    fresh ? h('b', {}, `${fresh} new`) : null,
    fresh ? ' · ' : null,
    `updated ${clock(at)} (${ageText(age)} ago) · ${working} of ${sources.length} sites`,
    age > FEED_LATE_MS ? ' · the cloud is late' : null,
    outbox.count() ? ` · ${plural(outbox.count(), 'change')} waiting to send` : null,
  ].filter(Boolean));
  $('status').title = sources.filter((source) => source.state !== 'ok').map((source) => `${source.name}: ${source.state}`).join(', ');
  $('status').classList.toggle('late', age > FEED_LATE_MS);
}

function drawControls() {
  const { filter } = state;
  const counts = tabCounts(state.listings);
  $('tabs').replaceChildren(...Object.entries(TAB_NAMES).map(([tab, name]) => h('button', {
    type: 'button', role: 'tab', 'aria-selected': String(filter.tab === tab), onclick: () => setFilter({ tab }),
  }, `${name} `, h('span', { class: 'count' }, String(counts[tab])))));
  const active = activeChips();
  fillRow($('quick'), [
    h('button', { type: 'button', class: `chip${active.length ? ' set' : ''}`, onclick: openSheet },
      icon('sliders'), 'Filters', active.length ? h('span', { class: 'n' }, String(active.length)) : null),
    chip('New only', filter.onlyNew, () => setFilter({ onlyNew: !filter.onlyNew })),
    ...Object.entries(TYPE_NAMES).map(([type, name]) => chip(name, filter.types.includes(type), () => setFilter({ types: toggled(filter.types, type) }))),
    ...active.map(([label, off]) => h('button', { type: 'button', class: 'chip set', 'aria-label': `Remove the filter: ${label}`, onclick: () => setFilter(off) }, label, icon('x'))),
  ]);
}

function saveNote(l, text) {
  const { [l.id]: _old, ...others } = state.notes;
  state.notes = text.trim() ? { ...others, [l.id]: text } : others;
  store.set('notes', state.notes);
}

function cardContext() {
  const redraw = (set) => (l) => {
    toggleIn(set, l.id);
    render();
  };
  const ctx = {
    seenUntil: state.seenUntil,
    nearTown: state.filter.nearTown,
    notes: state.notes,
    expanded: state.expanded,
    original: state.original,
    message: store.get('message', ''),
    sourceName: (id) => state.feed?.sources?.find((source) => source.id === id)?.name ?? id,
    onStatus: (l, status) => setStatus(l, status),
    onExpand: redraw(state.expanded),
    onOriginal: redraw(state.original),
    onNote: saveNote,
    onCopyMessage: (button) => navigator.clipboard.writeText(ctx.message).then(() => 'Copied', () => 'Could not copy').then((said) => {
      button.textContent = said;
    }),
    onShare: (l) => {
      const url = webUrl(l.urls?.[0]);
      if (!url) return;
      if (navigator.share) navigator.share({ title: titleOf(l, ctx), url }).catch(() => {});
      else navigator.clipboard.writeText(url).then(() => toast('Link copied'), () => toast('Could not copy the link'));
    },
  };
  return ctx;
}

function showMap(shown, ctx) {
  const marked = shown.map((l) => ({ ...l, isNew: isNewListing(l) }));
  drawMap($('map'), marked, { popupOf: (group) => spot(group, ctx), fallback: hunted()[0] }).then((placed) => {
    $('map-note').textContent = placed < shown.length ? `${shown.length - placed} of these have no known place and are only in the list.` : '';
  }, (error) => notice(`${error.message}.`, true));
}

function render() {
  const hasKey = Boolean(state.key);
  $('app').hidden = !hasKey;
  $('no-key').hidden = hasKey;
  if (!hasKey || !state.feed) return;
  const overlaid = overlayPending(state.feed.listings, state.pending, Date.now());
  if (Object.keys(overlaid.pending).length !== Object.keys(state.pending).length) {
    state.pending = overlaid.pending;
    store.set('pending', state.pending);
  }
  state.listings = overlaid.listings;
  const shown = applyFilter(overlaid.listings, currentFilter());
  drawStatus();
  drawControls();
  const median = medianRent(shown);
  $('summary').textContent = `${plural(shown.length, 'listing')}${state.filter.nearTown ? ` around ${state.filter.nearTown}` : ''}${median == null ? '' : ` · median ${median} €`}`;
  $('apply').textContent = `Show ${plural(shown.length, 'listing')}`;
  const isMap = state.view === 'map';
  $('view-list').setAttribute('aria-pressed', String(!isMap));
  $('view-map').setAttribute('aria-pressed', String(isMap));
  $('list').hidden = isMap;
  $('map-wrap').hidden = !isMap;
  const ctx = cardContext();
  if (isMap) {
    $('more').hidden = true;
    showMap(shown, ctx);
    return;
  }
  $('list').classList.toggle('animate', state.animate);
  state.animate = false;
  $('list').replaceChildren(...(shown.length
    ? shown.slice(0, state.shown).map((l) => safeCard(l, ctx))
    : [h('p', { class: 'empty' }, 'Nothing here. Loosen the filters, pick “All towns” or look in another tab.')]));
  $('more').hidden = shown.length <= state.shown;
  $('more').textContent = `Show ${Math.min(PAGE_SIZE, shown.length - state.shown)} more`;
}

// ---- wiring ----

function setView(view) {
  state.view = view;
  state.animate = true;
  store.set('view', view);
  render();
}

const THEMES = { dark: ['Night', '#080b18'], light: ['Light', '#f3f4fb'] };

function applyTheme(theme = store.get('theme', 'dark')) {
  const name = theme in THEMES ? theme : 'dark';
  store.set('theme', name);
  document.documentElement.dataset.theme = name;
  $('theme-color').content = THEMES[name][1];
  $('theme').replaceChildren(...Object.entries(THEMES).map(([id, [label]]) => chip(label, id === name, () => applyTheme(id))));
}

function bindSettings() {
  applyTheme();
  $('message').value = store.get('message', '');
  $('message').addEventListener('input', () => store.set('message', $('message').value));
  $('open-settings').addEventListener('click', () => $('settings').showModal());
  for (const id of ['close-settings', 'done-settings']) $(id).addEventListener('click', () => $('settings').close());
  $('settings').addEventListener('close', render);
  $('forget').addEventListener('click', () => {
    if (!confirm('Forget the key, your notes and your filters on this device?')) return;
    Object.keys(localStorage).filter((name) => name.startsWith('rooms.')).forEach((name) => localStorage.removeItem(name));
    history.replaceState(null, '', location.pathname);
    location.reload();
  });
  // A tap on the dimmed page behind a sheet closes it.
  for (const id of ['sheet', 'settings']) {
    $(id).addEventListener('click', (event) => {
      if (event.target === $(id)) $(id).close();
    });
  }
}

function bindList() {
  $('sort').value = state.filter.sort;
  $('text').value = state.filter.text;
  $('sort').addEventListener('change', () => setFilter({ sort: $('sort').value }));
  $('text').addEventListener('input', () => setFilter({ text: $('text').value }));
  $('view-list').addEventListener('click', () => setView('list'));
  $('view-map').addEventListener('click', () => setView('map'));
  $('refresh').addEventListener('click', refresh);
  $('more').addEventListener('click', () => {
    state.shown += PAGE_SIZE;
    render();
  });
  $('top').addEventListener('click', () => scrollTo({ top: 0, behavior: 'smooth' }));
  addEventListener('scroll', () => {
    $('top').hidden = scrollY < TOP_BUTTON_AFTER_PX || !$('toast').hidden;
  }, { passive: true });
}

function bindArea() {
  $('area').addEventListener('submit', searchHere);
  $('radius').addEventListener('change', () => !$('town').value.trim() && setFilter({ nearKm: Number($('radius').value) }));
  $('town').addEventListener('input', showSuggestions);
  $('town').addEventListener('focus', () => $('town').select());
  $('town').addEventListener('keydown', (event) => {
    if (event.key === 'Escape') $('suggest').hidden = true;
  });
  document.addEventListener('click', (event) => {
    if (!$('area').contains(event.target)) $('suggest').hidden = true;
  });
}

async function start() {
  if (reloadIfOutdated()) return;
  document.documentElement.dataset.theme = store.get('theme', 'dark') === 'light' ? 'light' : 'dark';
  state.key = readKey();
  render();
  if (!state.key) return;
  bindList();
  bindArea();
  bindSheet();
  bindSettings();
  document.addEventListener('visibilitychange', () => {
    // What was on the page when he left is "seen": the next visit marks only what came after.
    if (document.hidden && state.feed) store.set('seen', state.feed.now);
    else if (!document.hidden) refreshUnlessTyping();
  });
  setInterval(() => !document.hidden && refreshUnlessTyping(), REFRESH_MS);
  // The private link opened in a tab that already shows the page only changes the part after #.
  addEventListener('hashchange', () => location.reload());
  fetch('towns.json').then((response) => response.json()).then((towns) => {
    state.towns = towns;
  }).catch(() => notice('The list of towns could not be loaded; reload the page to add a town.', true));
  await refresh();
}

start();
