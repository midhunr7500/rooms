// The Jobs page: working student jobs and internships in Germany from the cloud's hunt (jobs.bin), best match with the CV
// first. Saved, applied and hidden go back to the cloud like the rooms' statuses. The logic with tests is in jobs-core.js.
import { createOutbox, loadFile, readKey, REFRESH_MS, reloadIfOutdated, store, WrongKeyError } from './cloud.js?v=4c480de816';
import { ageText, overlayPending } from './core.js?v=4c480de816';
import { $, h, icon, link, shortDate, webUrl } from './dom.js?v=4c480de816';
import { applyJobFilter, HOMES, jobCounts, matchOf, NEAR_KM } from './jobs-core.js?v=4c480de816';

const PAGE_SIZE = 25;
const TOAST_MS = 5000;
const DESCRIPTION_PREVIEW = 260;
const TAB_NAMES = { browse: 'Browse', saved: 'Saved', applied: 'Applied', hidden: 'Hidden' };
const CATEGORY_NAMES = { working_student: 'Working student', internship: 'Internship' };
const MATCH_NAMES = { strong: 'Strong match', good: 'Good match', fair: 'Fair match' };
const SAID = { interested: 'Saved', applied: 'Marked as applied', skipped: 'Hidden', new: 'Back in the list' };
const ACTIONS = {
  new: [['Applied', 'applied', 'check'], ['Hide', 'skipped', 'x']],
  interested: [['Applied', 'applied', 'check'], ['Hide', 'skipped', 'x']],
  applied: [['Not applied', 'interested', 'undo']],
  skipped: [['Restore', 'new', 'undo']],
};
const DEFAULT_FILTER = { tab: 'browse', sort: 'match', text: '', place: 'all', categories: [], goodOnly: false, easyGerman: false, onlyNew: false };

const state = {
  key: null,
  feed: null,
  jobs: [],
  shown: PAGE_SIZE,
  filter: { ...DEFAULT_FILTER, ...store.get('jobFilter', {}) },
  pending: store.get('jobPending', {}),
  seenUntil: store.get('jobSeen', null),
  expanded: new Set(),
  original: new Set(),
};
const outbox = createOutbox({ name: 'jobOutbox', getKey: () => state.key, getInboxes: () => state.feed?.web?.inboxes ?? [], onChange: () => drawStatus() });
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const isNew = (job) => job.status === 'new' && job.firstSeen > state.seenUntil;

function notice(text, isProblem = false) {
  $('notice').textContent = text ?? '';
  $('notice').hidden = !text;
  $('notice').classList.toggle('problem', isProblem);
}

let toastTimer = null;

function toast(text, undo = null) {
  $('toast-text').textContent = text;
  $('toast-undo').hidden = !undo;
  $('toast-undo').onclick = undo;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    $('toast').hidden = true;
  }, TOAST_MS);
}

function setStatus(job, status, isUndo = false) {
  const before = job.status;
  state.pending = { ...state.pending, [job.id]: { status, at: Date.now() } };
  store.set('jobPending', state.pending);
  outbox.queue('status', { listingId: job.id, status });
  render();
  toast(isUndo ? 'Undone' : SAID[status], isUndo ? null : () => setStatus({ ...job, status }, before, true));
}

function setFilter(change) {
  state.filter = { ...state.filter, ...change };
  state.shown = PAGE_SIZE;
  store.set('jobFilter', state.filter);
  render();
}

const chip = (label, isOn, onclick) => h('button', { type: 'button', class: 'chip', 'aria-pressed': String(isOn), onclick }, label);

function fillRow(row, chips) {
  const left = row.scrollLeft;
  row.replaceChildren(...chips);
  row.scrollLeft = left;
}

function toggle(set, id) {
  if (set.has(id)) set.delete(id);
  else set.add(id);
  render();
}

// ---- a job as a card ----

/** Notes are kept next to the rooms' notes, under the job's own id. */
function noteField(job) {
  const save = (event) => {
    const { [job.id]: _old, ...others } = store.get('notes', {});
    const text = event.target.value;
    store.set('notes', text.trim() ? { ...others, [job.id]: text } : others);
  };
  return h('textarea', { class: 'note', rows: 2, placeholder: 'Your note: contact person, deadline, answer…', 'aria-label': 'Your note', value: store.get('notes', {})[job.id] ?? '', oninput: save });
}

function share(job, title) {
  if (navigator.share) navigator.share({ title, url: job.url }).catch(() => {});
  else navigator.clipboard.writeText(job.url).then(() => toast('Link copied'), () => toast('Could not copy the link'));
}

function metaLine(job) {
  const match = matchOf(job);
  return h('p', { class: 'meta' },
    isNew(job) && h('span', { class: 'badge fresh' }, 'New'),
    h('span', { class: `match match-${match}` }, MATCH_NAMES[match]),
    [CATEGORY_NAMES[job.category], job.source, job.publishedAt && shortDate(job.publishedAt.slice(0, 10))].filter(Boolean).join(' · '));
}

function pills(job) {
  const home = HOMES[state.filter.place] ?? HOMES.landshut;
  const place = [job.city || 'Town not stated', job.distance != null && `${Math.round(job.distance)} km from ${home.label}`].filter(Boolean).join(' · ');
  return h('ul', { class: 'pills' }, h('li', {}, icon('pin'), place), job.homeOffice && h('li', {}, 'remote possible'),
    (job.flags ?? []).map((flag) => h('li', { class: 'flag' }, flag)));
}

function description(job, isEnglish) {
  const text = ((isEnglish && job.descriptionEn) || job.description || '').trim();
  if (!text) return null;
  const isOpen = state.expanded.has(job.id);
  const isLong = text.length > DESCRIPTION_PREVIEW;
  return h('p', { class: 'desc', lang: (isEnglish && job.descriptionEn) || job.language === 'en' ? 'en' : 'de' },
    isLong && !isOpen ? `${text.slice(0, DESCRIPTION_PREVIEW).trimEnd()}… ` : `${text} `,
    isLong && h('button', { type: 'button', class: 'text-button', onclick: () => toggle(state.expanded, job.id) }, isOpen ? 'Less' : 'More'));
}

function card(job) {
  const isEnglish = !state.original.has(job.id);
  const title = (isEnglish && job.titleEn) || job.title;
  const isSaved = job.status === 'interested';
  const skills = (job.reasons ?? []).filter((reason) => !/^(near|remote)/.test(reason));
  return h('article', { class: `card status-${job.status === 'applied' ? 'contacted' : job.status}${isNew(job) ? ' is-new' : ''}` },
    metaLine(job),
    ['new', 'interested'].includes(job.status) && h('button', {
      type: 'button', class: 'heart', 'aria-pressed': String(isSaved), 'aria-label': isSaved ? 'Remove from saved' : 'Save', onclick: () => setStatus(job, isSaved ? 'new' : 'interested'),
    }, icon('heart')),
    h('h2', { lang: (isEnglish && job.titleEn) || job.language === 'en' ? 'en' : 'de' }, title),
    h('p', { class: 'company' }, job.company || 'Company not stated'),
    pills(job),
    skills.length ? h('p', { class: 'why' }, `Fits your CV: ${skills.join(', ')}`) : null,
    description(job, isEnglish),
    isSaved || job.status === 'applied' ? noteField(job) : null,
    h('div', { class: 'actions' }, link(job.url, 'Open the job ↗', 'button primary'),
      (ACTIONS[job.status] ?? []).map(([label, status, glyph]) => h('button', { type: 'button', class: 'button', onclick: () => setStatus(job, status) }, icon(glyph), label))),
    h('p', { class: 'extras' },
      (job.titleEn || job.descriptionEn) && h('button', { type: 'button', class: 'text-button', onclick: () => toggle(state.original, job.id) }, isEnglish ? 'Original (German)' : 'English'),
      webUrl(job.url) && h('button', { type: 'button', class: 'text-button', onclick: () => share(job, title) }, 'Share')));
}

// ---- the page ----

function drawStatus() {
  if (!state.feed) return;
  const fresh = state.jobs.filter(isNew).length;
  $('status').replaceChildren(...[
    fresh ? h('b', {}, `${fresh} new · `) : null,
    state.feed.huntedAt ? `searched ${ageText(Date.now() - state.feed.huntedAt)} ago, every 6 hours` : 'the first search is still running',
    outbox.count() ? ` · ${plural(outbox.count(), 'change')} waiting to send` : null,
  ].filter(Boolean));
}

function drawControls() {
  const { filter } = state;
  const counts = jobCounts(state.jobs);
  $('tabs').replaceChildren(...Object.entries(TAB_NAMES).map(([tab, name]) => h('button', {
    type: 'button', role: 'tab', 'aria-selected': String(filter.tab === tab), onclick: () => setFilter({ tab }),
  }, `${name} `, h('span', { class: 'count' }, String(counts[tab])))));
  const places = [['all', 'All Germany'], ['landshut', `Landshut ${NEAR_KM} km`], ['munich', `Munich ${NEAR_KM} km`], ['remote', 'Remote possible']];
  fillRow($('places'), places.map(([place, label]) => chip(label, filter.place === place, () => setFilter({ place }))));
  const flip = (name, label) => chip(label, filter[name], () => setFilter({ [name]: !filter[name] }));
  fillRow($('quick'), [
    ...Object.entries(CATEGORY_NAMES).map(([id, name]) => {
      const isOn = filter.categories.includes(id);
      return chip(name, isOn, () => setFilter({ categories: isOn ? [] : [id] }));
    }),
    flip('goodOnly', 'Good matches'), flip('easyGerman', 'No B2/C1 German'), flip('onlyNew', 'New only'),
  ]);
  const { tab: _tab, sort: _sort, ...narrowing } = filter;
  $('reset').hidden = Object.entries(narrowing).every(([name, value]) => JSON.stringify(value) === JSON.stringify(DEFAULT_FILTER[name]));
}

function render() {
  $('app').hidden = !state.key;
  $('no-key').hidden = Boolean(state.key);
  if (!state.feed) return;
  const overlaid = overlayPending(state.feed.jobs, state.pending, Date.now());
  state.pending = overlaid.pending;
  store.set('jobPending', state.pending);
  state.jobs = overlaid.listings;
  const shown = applyJobFilter(state.jobs, { ...state.filter, newSince: state.filter.onlyNew ? state.seenUntil : null });
  drawStatus();
  drawControls();
  $('summary').textContent = `${plural(shown.length, 'job')} · ${shown.filter((job) => matchOf(job) === 'strong').length} strong`;
  $('list').replaceChildren(...(shown.length
    ? shown.slice(0, state.shown).map(card)
    : [h('p', { class: 'empty' }, 'Nothing here. Clear the filters or look in another tab.')]));
  $('more').hidden = shown.length <= state.shown;
  $('more').textContent = `Show ${Math.min(PAGE_SIZE, shown.length - state.shown)} more`;
}

async function refresh() {
  $('refresh').disabled = true;
  try {
    state.feed = await loadFile(state.key, 'jobs.bin');
    if (state.seenUntil == null) state.seenUntil = state.feed.huntedAt ?? Date.now();
    notice(null);
    await outbox.send();
  } catch (error) {
    notice(error instanceof WrongKeyError ? error.message : `Can't load the jobs right now (${error.message}).`, true);
  } finally {
    $('refresh').disabled = false;
    render();
  }
}

const isTyping = () => Boolean(document.activeElement?.classList.contains('note'));

function bind() {
  $('text').value = state.filter.text;
  $('sort').value = state.filter.sort;
  $('text').addEventListener('input', () => setFilter({ text: $('text').value }));
  $('sort').addEventListener('change', () => setFilter({ sort: $('sort').value }));
  $('reset').addEventListener('click', () => {
    $('text').value = '';
    setFilter({ ...DEFAULT_FILTER, tab: state.filter.tab, sort: state.filter.sort });
  });
  $('refresh').addEventListener('click', refresh);
  $('more').addEventListener('click', () => {
    state.shown += PAGE_SIZE;
    render();
  });
  document.addEventListener('visibilitychange', () => {
    // What was on the page when he left is "seen": the next visit marks only what came after.
    if (document.hidden && state.feed) store.set('jobSeen', state.feed.huntedAt ?? Date.now());
    else if (!document.hidden && !isTyping()) refresh();
  });
  setInterval(() => !document.hidden && !isTyping() && refresh(), REFRESH_MS);
}

async function start() {
  if (reloadIfOutdated()) return;
  document.documentElement.dataset.theme = store.get('theme', 'dark') === 'light' ? 'light' : 'dark';
  state.key = readKey();
  render();
  addEventListener('hashchange', () => location.reload());
  if (!state.key) return;
  bind();
  await refresh();
}

start();
