// The Jobs page's logic with no page in it (tests/web-jobs.test.mjs): matches, filters, sorting.
import { fold, kmFrom } from './core.js?v=4c480de816';

export const HOMES = { landshut: { label: 'Landshut', lat: 48.537, lng: 12.1522 }, munich: { label: 'Munich', lat: 48.1374, lng: 11.5755 } };
export const NEAR_KM = 50;
const STRONG = 14;
const GOOD = 8;

/** How well a job fits the CV: the cloud's score (src/jobs/score.mjs) in three steps. */
export const matchOf = (job) => (job.score >= STRONG ? 'strong' : job.score >= GOOD ? 'good' : 'fair');
export const needsGerman = (job) => (job.flags ?? []).some((flag) => flag.startsWith('German '));

const TABS = {
  browse: (job) => job.status === 'new',
  saved: (job) => job.status === 'interested',
  applied: (job) => job.status === 'applied',
  hidden: (job) => job.status === 'skipped',
};
export const jobCounts = (jobs) => Object.fromEntries(Object.entries(TABS).map(([tab, has]) => [tab, jobs.filter(has).length]));

const byScore = (a, b) => b.score - a.score || b.firstSeen - a.firstSeen;
const byDistance = (a, b) => {
  const left = a.distance ?? Infinity;
  const right = b.distance ?? Infinity;
  return left === right ? byScore(a, b) : left - right;
};
const SORTS = {
  match: byScore,
  newest: (a, b) => String(b.publishedAt ?? '').localeCompare(String(a.publishedAt ?? '')) || byScore(a, b),
  near: byDistance,
};

/** The jobs of filter.tab that fit, sorted; `distance` is km from the chosen home, from Landshut when none is chosen. */
export function applyJobFilter(jobs, filter) {
  const words = fold(filter.text).split(/\s+/).filter(Boolean);
  const inTab = TABS[filter.tab] ?? TABS.browse;
  const isNear = filter.place in HOMES;
  const home = HOMES[filter.place] ?? HOMES.landshut;
  const fits = (job) => {
    if (!inTab(job)) return false;
    if (filter.categories?.length && !filter.categories.includes(job.category)) return false;
    if (isNear && !(job.distance != null && job.distance <= NEAR_KM)) return false;
    if (filter.place === 'remote' && !job.homeOffice) return false;
    if (filter.goodOnly && matchOf(job) === 'fair') return false;
    if (filter.easyGerman && needsGerman(job)) return false;
    if (filter.newSince != null && !(job.firstSeen > filter.newSince)) return false;
    if (!words.length) return true;
    // Matched from the start of a word: "ROS" is not "großes".
    const text = ` ${fold([job.title, job.titleEn, job.company, job.city, job.description, job.descriptionEn, ...(job.reasons ?? [])].join(' ')).replace(/[^a-z0-9+#]+/g, ' ')}`;
    return words.every((word) => text.includes(` ${word}`));
  };
  return jobs.map((job) => ({ ...job, distance: kmFrom(home, job) })).filter(fits).sort(SORTS[filter.sort] ?? SORTS.match);
}
