// The map view: one pin per spot that has listings (ads placed only by town share a spot, so a pin carries a count).
// Leaflet (vendor/, loaded when the map is first opened) with OpenStreetMap tiles.
import { h } from './dom.js?v=4c480de816';

const TILES = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
// Static text, set by Leaflet as HTML: no listing data goes in here.
const ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors';
const SPOT_DECIMALS = 3; // about 100 m

let map = null;
let pins = null;
let shownIds = '';

function leaflet() {
  if (window.L) return Promise.resolve(window.L);
  return new Promise((resolve, reject) => {
    document.head.append(h('link', { rel: 'stylesheet', href: 'vendor/leaflet.css' }));
    document.head.append(h('script', { src: 'vendor/leaflet.js', onload: () => resolve(window.L), onerror: () => reject(new Error('The map could not be loaded')) }));
  });
}

const hasPlace = (l) => Number.isFinite(l.lat) && Number.isFinite(l.lng);

/**
 * Draws [listings] into [container]; popupOf(listings at one spot) gives a pin's popup. -> how many have a place.
 * The view moves only when the set of listings changed: saving one from a popup leaves the map where it is.
 */
export async function drawMap(container, listings, { popupOf, fallback }) {
  const L = await leaflet();
  if (!map) {
    map = L.map(container, { zoomControl: true });
    map.attributionControl.setPrefix(false);
    // The page sends no referrer at all (index.html); the tile server asks for the site's origin.
    L.tileLayer(TILES, { maxZoom: 18, attribution: ATTRIBUTION, referrerPolicy: 'origin' }).addTo(map);
    pins = L.layerGroup().addTo(map);
  }
  const placed = listings.filter(hasPlace);
  const spots = new Map();
  for (const l of placed) {
    const key = `${l.lat.toFixed(SPOT_DECIMALS)},${l.lng.toFixed(SPOT_DECIMALS)}`;
    spots.set(key, [...(spots.get(key) ?? []), l]);
  }
  pins.clearLayers();
  for (const group of spots.values()) {
    const [first] = group;
    const kind = group.some((l) => l.status === 'interested') ? 'saved' : group.some((l) => l.isNew) ? 'fresh' : 'plain';
    const pin = L.divIcon({ className: `pin pin-${kind}`, html: String(group.length), iconSize: [34, 34] });
    L.marker([first.lat, first.lng], { icon: pin, keyboard: true, title: `${group.length} here` }).bindPopup(() => popupOf(group), { minWidth: 210, maxWidth: 260, autoPanPadding: [16, 16] }).addTo(pins);
  }
  const ids = placed.map((l) => l.id).join('|');
  map.invalidateSize();
  if (ids !== shownIds) {
    shownIds = ids;
    if (placed.length) map.fitBounds(L.latLngBounds(placed.map((l) => [l.lat, l.lng])).pad(0.15), { maxZoom: 14 });
    else if (fallback) map.setView([fallback.lat, fallback.lng], 11);
  }
  return placed.length;
}
