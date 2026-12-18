/** Reads events from a page: JSON-LD first, plain HTML as a fallback. */
import * as cheerio from 'cheerio';
import type { EventItem } from './types.js';

type Json = Record<string, unknown>;

const asList = (value: unknown): unknown[] => (value === undefined || value === null ? [] : Array.isArray(value) ? value : [value]);
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Turns HTML entities and tags inside a value into plain text. */
function clean(value: unknown): string {
  if (typeof value !== 'string') return '';
  return cheerio.load(value.replace(/&lt;/g, '<').replace(/&gt;/g, '>')).text().replace(/\s+/g, ' ').trim();
}

/** JSON-LD nests freely, so we look through every object for events. */
function findEvents(node: unknown, found: Json[] = []): Json[] {
  if (Array.isArray(node)) {
    for (const child of node) findEvents(child, found);
  } else if (isObject(node)) {
    if (asList(node['@type']).some((type) => String(type).endsWith('Event'))) found.push(node);
    for (const child of Object.values(node)) findEvents(child, found);
  }
  return found;
}

function toEvent(data: Json, pageUrl: string, pageTags: string[]): EventItem | undefined {
  const title = clean(data.name);
  const start = typeof data.startDate === 'string' ? data.startDate : '';
  if (!title || !start) return undefined;

  const place = asList(data.location).find(isObject) ?? {};
  const address = isObject(place.address) ? Object.values(place.address).join(' ') : clean(place.address);
  // Some sites give the location as plain text instead of a Place object.
  const venue = clean(place.name) || clean(data.location);
  const types = asList(data['@type']).map(String).filter((type) => type !== 'Event');

  return {
    title,
    start,
    end: typeof data.endDate === 'string' ? data.endDate : undefined,
    venue: venue || undefined,
    location: `${venue} ${address}`.trim(),
    description: clean(data.description),
    url: URL.parse(String(data.url ?? ''), pageUrl)?.href ?? pageUrl,
    // "MusicEvent" becomes the tag "Music Event".
    tags: [...types.map((t) => t.replace(/([a-z])([A-Z])/g, '$1 $2')), ...asList(data.keywords).map(clean), ...pageTags],
  };
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const WRITTEN_DATE = /(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*,?\s+(\d{4})(?:\s*\|\s*(\d{1,2}):(\d{2})\s*(am|pm))?/gi;

/** "12 Dec 2026 | 11:00 AM" -> "2026-12-12T11:00:00" (the time is optional). */
export function writtenDates(text: string): string[] {
  const two = (n: number) => String(n).padStart(2, '0');
  return [...text.matchAll(WRITTEN_DATE)].map(([, day, month, year, hour, minute, half]) => {
    const date = `${year}-${two(MONTHS.indexOf(month!.toLowerCase()) + 1)}-${two(Number(day))}`;
    if (!hour) return date;
    const hours = (Number(hour) % 12) + (half!.toLowerCase() === 'pm' ? 12 : 0);
    return `${date}T${two(hours)}:${minute}:00`;
  });
}

export function extractEvents(html: string, pageUrl: string): EventItem[] {
  const $ = cheerio.load(html);
  const found: Json[] = [];
  $('script[type="application/ld+json"]').each((_, element) => {
    try {
      const data: unknown = JSON.parse($(element).text());
      findEvents(data, found);
    } catch {
      // Broken JSON on one block should not lose the rest of the page.
    }
  });

  // WordPress event sites put the category in a CSS class. Only trust it on a single-event page.
  const classes = $('[class*="tribe_events_cat-"]').map((_, e) => $(e).attr('class')).get().join(' ');
  const pageTags =
    found.length === 1
      ? [...new Set([...classes.matchAll(/tribe_events_cat-([\w-]+)/g)].map((m) => m[1]!.replaceAll('-', ' ')))]
      : [];

  if (found.length > 0) {
    return found.map((data) => toEvent(data, pageUrl, pageTags)).filter((event) => event !== undefined);
  }

  // A category page is a list, never a single event.
  if (/\/category\//.test(pageUrl)) return [];

  // Fallback: only when the page has both a title and a date we can read.
  // The date is either a <time datetime> tag or text in an element named "event-date".
  const dated = $('[class*="event-date"]').map((_, e) => writtenDates($(e).text()).join()).get().filter(Boolean);
  if (new Set(dated).size > 2) return [];
  const written = writtenDates($('[class*="event-date"]').first().text());
  // Many different <time> dates mean a list of events, not one event.
  const times = new Set($('time[datetime]').map((_, e) => $(e).attr('datetime')).get());
  const start = written[0] ?? (times.size <= 2 ? [...times][0] : undefined);
  let title = clean($('meta[property="og:title"]').attr('content'));
  // Drop the site name that is often added to the end of a title.
  const siteName = clean($('meta[property="og:site_name"]').attr('content'));
  if (siteName) title = title.split(` | ${siteName}`)[0]!.split(` - ${siteName}`)[0]!;
  if (!title || !start) return [];
  const description = clean($('meta[property="og:description"]').attr('content'));
  return [{ title, start, end: written[1], location: '', description, url: pageUrl, tags: [] }];
}

/** True if the event is over. Unreadable dates count as over, so they are never shown. */
export function hasEnded(event: EventItem, now = new Date()): boolean {
  const last = event.end || event.start;
  // A date without a time lasts until the end of that day.
  const time = Date.parse(last.length === 10 ? `${last}T23:59:59` : last);
  return Number.isNaN(time) || time < now.getTime();
}
