/** Word matching for categories and cities. The categories themselves come from the site. */
import type { EventItem } from './types.js';

const CITY_NAMES = [
  ['bengaluru', 'bangalore'],
  ['mumbai', 'bombay'],
  ['chennai', 'madras'],
  ['kolkata', 'calcutta'],
  ['gurugram', 'gurgaon'],
];

/** Lower case, with punctuation turned into single spaces. */
export function normalise(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
}

export function cityNames(city: string): string[] {
  const word = normalise(city);
  return CITY_NAMES.find((names) => names.includes(word)) ?? [word];
}

/** Cities, and well-known areas of them, that sites commonly put in page addresses. */
const KNOWN_PLACES = [
  'delhi', 'hauz khas', 'noida', 'gurugram', 'gurgaon', 'mumbai', 'bombay', 'pune', 'chennai', 'madras',
  'hyderabad', 'kolkata', 'calcutta', 'ahmedabad', 'jaipur', 'goa', 'chandigarh', 'kochi', 'lucknow',
  'indore', 'bengaluru', 'bangalore',
];

/** True when a page address is clearly about somewhere other than the wanted city. */
export function isOtherCity(url: string, cities: string[]): boolean {
  if (cities.length === 0) return false;
  const path = new URL(url).pathname.toLowerCase();
  if (findWord(path, cities)) return false;
  // "comedy-in-some-area-book-tickets" is a listing for a place that is not our city.
  return findWord(path, KNOWN_PLACES) !== undefined || /-in-[a-z0-9-]+-book-tickets\/?$/.test(path);
}

/** A page that lists one category, such as /events/category/art/ or comedy-in-bengaluru-book-tickets. */
export function categoryOfPage(url: string, words: string[]): string | undefined {
  const path = new URL(url).pathname.toLowerCase();
  const isListing = /\/(category|find|topics)\/|-in-[a-z0-9-]+-book-tickets\/?$/.test(path);
  return isListing ? findWord(path, words) : undefined;
}

/**
 * True when the address itself names the city (bangaloreinternationalcentre.org),
 * so every event there is local and filtering by city would only lose results.
 */
export function isCitySite(host: string, city: string): boolean {
  return cityNames(city).some((name) => host.includes(name.replaceAll(' ', '')));
}

/** "non-fiction" must stay one word, or a search for "fiction" would return it. */
const words = (text: string) => normalise(text).replace(/\bnon /g, 'non');

/** Whole-word search, singular or plural, so "art" does not match "party". */
export function findWord(text: string, wanted: string[]): string | undefined {
  const haystack = ` ${words(text).replaceAll('state of the art', ' ')} `;
  return wanted.find((entry) => {
    const word = words(entry);
    const single = word.length > 3 && word.endsWith('s') ? word.slice(0, -1) : word;
    return word !== '' && (haystack.includes(` ${single} `) || haystack.includes(` ${single}s `));
  });
}

/** Returns why the event matches, or undefined. The most reliable places come first. */
export function matchCategory(event: EventItem, categories: string[]): string | undefined {
  // Report the site's own category name in full, e.g. "performance art".
  const tag = event.tags.find((t) => findWord(t, categories));
  if (tag) return `site category: "${tag}"`;

  const places: [string, string][] = [
    ['title', event.title],
    ['description only', event.description],
  ];
  for (const [place, text] of places) {
    const word = findWord(text, categories);
    if (word) return `${place}: "${word}"`;
  }
  return undefined;
}
