// One listing as a card (the list) and as a short row (the map's popups). What a card does when it is tapped comes in
// through `ctx`, so nothing here touches the page's state.
import { ageText, perM2, rentOf } from './core.js?v=4c480de816';
import { h, icon, link, shortDate } from './dom.js?v=4c480de816';

const DESCRIPTION_PREVIEW = 240;
const TRANSLATE_MAX_CHARS = 3000;
export const TYPE_NAMES = { wg: 'WG room', single: '1-room', apartment: 'Apartment', student: 'Student room' };
// The buttons a card offers besides the heart, for the status it has: [label, status it sets, icon].
const ACTIONS = {
  new: [['Contacted', 'contacted', 'check'], ['Hide', 'hidden', 'x']],
  interested: [['Contacted', 'contacted', 'check'], ['Hide', 'hidden', 'x']],
  contacted: [['Hide', 'hidden', 'x']],
  viewing: [['Hide', 'hidden', 'x']],
  hidden: [['Restore', 'new', 'undo']],
  rejected: [['Restore', 'new', 'undo']],
};
const HAS_HEART = ['new', 'interested', 'contacted', 'viewing'];

const badge = (text, cls) => h('span', { class: `badge ${cls}` }, text);
const isEnglish = (l, ctx) => !ctx.original.has(l.id);
export const titleOf = (l, ctx) => (isEnglish(l, ctx) && l.titleEn) || l.title || 'Untitled listing';
const langOf = (l, english) => (english || l.language === 'en' ? 'en' : 'de');

function hostName(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
}

/** "650 € warm · 18 m² · 36 €/m²", the rent large. */
export function price(l) {
  const rent = rentOf(l);
  const each = perM2(l);
  return h('p', { class: 'price' },
    rent == null ? h('span', { class: 'unknown' }, 'Rent not stated') : [h('strong', {}, `${Math.round(rent)} €`), h('span', { class: 'kind' }, l.rentWarm == null ? ' cold' : ' warm')],
    l.sizeM2 ? h('span', { class: 'more' }, ` · ${l.sizeM2} m²`) : null,
    each ? h('span', { class: 'more' }, ` · ${Math.round(each)} €/m²`) : null);
}

function heart(l, ctx) {
  if (!HAS_HEART.includes(l.status)) return null;
  const isSaved = l.status === 'interested';
  return h('button', {
    type: 'button', class: 'heart', 'aria-pressed': String(isSaved), 'aria-label': isSaved ? 'Remove from saved' : 'Save',
    onclick: () => ctx.onStatus(l, isSaved ? 'new' : 'interested'),
  }, icon('heart'));
}

function pills(l, ctx) {
  const place = [l.district, l.city].filter(Boolean).join(', ') || l.postcode;
  const away = l.distance == null ? '' : ` · ${l.distance.toFixed(1)} km${ctx.nearTown ? ` from ${ctx.nearTown}` : ''}`;
  const items = [
    place && [icon('pin'), `${place}${away}`],
    l.availableFrom && `from ${shortDate(l.availableFrom)}${l.availableTo ? ` to ${shortDate(l.availableTo)}` : ''}`,
    l.furnished === true && 'furnished',
    l.furnished === false && 'unfurnished',
    l.type === 'apartment' && l.rooms != null && `${l.rooms} ${l.rooms === 1 ? 'room' : 'rooms'}`,
    l.type === 'wg' && l.rooms != null && `flat share of ${l.rooms} rooms`,
  ].filter(Boolean);
  return items.length ? h('ul', { class: 'pills' }, items.map((item) => h('li', {}, item))) : null;
}

function description(l, ctx) {
  const english = isEnglish(l, ctx) && l.descriptionEn;
  const text = (english || l.description || '').trim();
  if (!text) return null;
  const isLong = text.length > DESCRIPTION_PREVIEW;
  const isOpen = ctx.expanded.has(l.id);
  return h('p', { class: 'desc', lang: langOf(l, english) },
    isLong && !isOpen ? `${text.slice(0, DESCRIPTION_PREVIEW).trimEnd()}… ` : `${text} `,
    isLong && h('button', { type: 'button', class: 'text-button', onclick: () => ctx.onExpand(l) }, isOpen ? 'Less' : 'More'));
}

function note(l, ctx) {
  const saved = ctx.notes[l.id] ?? '';
  if (!saved && !['interested', 'contacted', 'viewing'].includes(l.status)) return null;
  return h('textarea', {
    class: 'note', rows: 2, placeholder: 'Your note: viewing on Friday, asked about the deposit…', value: saved, 'aria-label': 'Your note',
    oninput: (event) => ctx.onNote(l, event.target.value),
  });
}

function extras(l, ctx) {
  const text = [l.title, l.description].filter(Boolean).join('\n\n').slice(0, TRANSLATE_MAX_CHARS);
  const where = l.lat != null ? `${l.lat},${l.lng}` : [l.postcode, l.district, l.city].filter(Boolean).join(' ');
  const url = l.urls?.[0];
  // Nothing but a plain address: "a@b.de?bcc=…" would open a draft with a hidden recipient.
  const email = /^[\w.+-]+@[\w-]+(\.[\w-]+)+$/.test(l.contact?.email ?? '') ? l.contact.email : null;
  const phone = typeof l.contact?.phone === 'string' ? l.contact.phone : null;
  const hasEnglish = Boolean(l.titleEn || l.descriptionEn);
  return h('p', { class: 'extras' },
    hasEnglish && h('button', { type: 'button', class: 'text-button', onclick: () => ctx.onOriginal(l) }, isEnglish(l, ctx) ? 'Original (German)' : 'English'),
    l.language === 'de' && !hasEnglish && link(`https://translate.google.com/?sl=auto&tl=en&op=translate&text=${encodeURIComponent(text)}`, 'Translate'),
    where && link(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(where)}`, 'Google Maps'),
    url && h('button', { type: 'button', class: 'text-button', onclick: () => ctx.onShare(l) }, 'Share'),
    ctx.message && h('button', { type: 'button', class: 'text-button', onclick: (event) => ctx.onCopyMessage(event.target) }, 'Copy my message'),
    phone && h('a', { href: `tel:${phone.replace(/[^+\d]/g, '')}` }, phone),
    email && h('a', { href: `mailto:${email}` }, 'Email'));
}

export function card(l, ctx) {
  const isNew = l.status === 'new' && l.firstSeen > ctx.seenUntil;
  return h('article', { class: `card status-${l.status}${isNew ? ' is-new' : ''}`, id: `card-${l.id}` },
    h('p', { class: 'meta' },
      isNew && badge('New', 'fresh'),
      l.gone && badge('No longer listed', 'gone'),
      l.scamFlags?.length ? badge('Looks suspicious', 'warn') : null,
      `${TYPE_NAMES[l.type] ?? l.type} · ${ctx.sourceName(l.source)} · ${ageText(Date.now() - l.firstSeen)} ago`),
    heart(l, ctx),
    h('h2', { lang: langOf(l, isEnglish(l, ctx) && l.titleEn) }, titleOf(l, ctx)),
    price(l),
    pills(l, ctx),
    description(l, ctx),
    note(l, ctx),
    h('div', { class: 'actions' },
      (l.urls ?? []).map((url, index) => link(url, `${index ? 'Also on' : 'Open on'} ${hostName(url) ?? ctx.sourceName(l.source)} ↗`, 'button primary')),
      (ACTIONS[l.status] ?? []).map(([label, status, glyph]) => h('button', { type: 'button', class: 'button', onclick: () => ctx.onStatus(l, status) }, icon(glyph), label))),
    extras(l, ctx));
}

/** A listing whose data breaks the card still gets a line and its link, and the rest of the list stays. */
export function safeCard(l, ctx) {
  try {
    return card(l, ctx);
  } catch {
    return h('article', { class: 'card' }, h('h2', {}, String(l?.title ?? 'A listing that could not be shown')), link(l?.urls?.[0], 'Open ↗', 'button primary'));
  }
}

/** The listings at one spot of the map: title (to the original ad), rent, a heart each. */
export function spot(listings, ctx) {
  return h('div', { class: 'spot' }, listings.slice(0, 8).map((l) => h('div', { class: 'spot-row' },
    h('div', {}, link(l.urls?.[0], titleOf(l, ctx), 'spot-title') ?? h('span', { class: 'spot-title' }, titleOf(l, ctx)), price(l)),
    heart(l, ctx))),
  listings.length > 8 && h('p', { class: 'hint' }, `and ${listings.length - 8} more here: see the list`));
}
