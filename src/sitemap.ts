/** Decides which pages are worth visiting: links on a page, and sitemaps. */
import * as cheerio from 'cheerio';
import { XMLParser } from 'fast-xml-parser';
import { findWord, isOtherCity, normalise } from './categories.js';
import type { PoliteClient } from './robots.js';
import { ScrapeError } from './types.js';

export interface Candidate {
  url: string;
  lastmod: string;
  score: number;
}

/** Words that make a page more interesting. */
export interface Interest {
  categories: string[];
  cities: string[];
}

const MAX_SITEMAP_FILES = 10;
const parser = new XMLParser({ isArray: (name) => name === 'url' || name === 'sitemap' });

interface SitemapXml {
  sitemapindex?: { sitemap?: Entry[] };
  urlset?: { url?: Entry[] };
}

interface Entry {
  loc: string;
  lastmod?: string;
}

/** Turns %20 and the like back into characters; badly encoded paths stay as they are. */
function readable(path: string): string {
  try {
    return decodeURI(path);
  } catch {
    return path;
  }
}

/** Higher scores are visited first. Zero means "not worth a visit". */
export function score(url: string, { categories, cities }: Interest): number {
  if (isOtherCity(url, cities)) return 0;
  const path = normalise(readable(new URL(url).pathname));
  let points = /\bevents?\b/.test(path) ? 2 : 0;
  if (findWord(path, categories)) points += 3;
  // A city only helps a page that already looks relevant.
  if (points > 0 && findWord(path, cities)) points += 3;
  return points;
}

/** Same-site links found on a page. This is how a site's own category pages are discovered. */
export function linksFrom(html: string, pageUrl: string, interest: Interest, contentOnly = false): Candidate[] {
  const $ = cheerio.load(html);
  // Menus and footers repeat on every page and are not part of a category's list.
  if (contentOnly) $('nav, header, footer').remove();
  const found: Candidate[] = [];
  $('a[href]').each((_, element) => {
    const link = URL.parse($(element).attr('href') ?? '', pageUrl);
    if (!link || link.host !== new URL(pageUrl).host) return;
    link.hash = '';
    // Filter, export and "past events" links only lead to repeats or old entries.
    if (link.search || /\bpast\b/.test(link.pathname)) return;
    const points = score(link.href, interest);
    // A link found on the page the user chose is a little better than a sitemap entry.
    if (points > 0) found.push({ url: link.href, lastmod: '', score: points + 1 });
  });
  return found;
}

/** The "next page" link of a listing, if it has one. */
export function nextPage(html: string, pageUrl: string): string | undefined {
  const href = cheerio.load(html)('a[rel="next"], a[class*="nav__next"]').first().attr('href');
  const link = href ? URL.parse(href, pageUrl) : null;
  return link && link.host === new URL(pageUrl).host ? link.href : undefined;
}

/** Event sitemaps first, then newest. Sitemaps of tags, venues and the like come later. */
function sitemapRank({ loc }: Entry): number {
  const name = loc.toLowerCase();
  if (!name.includes('event')) return 0;
  return /tag|cat|artist|venue/.test(name) ? 1 : 2;
}

export async function fromSitemaps(client: PoliteClient, start: URL, interest: Interest): Promise<Candidate[]> {
  const listed = (await client.robotsFor(start)).getSitemaps();
  const newestLast = (a: Entry, b: Entry) =>
    sitemapRank(b) - sitemapRank(a) || String(b.lastmod ?? '').localeCompare(String(a.lastmod ?? ''));
  let queue: Entry[] = (listed.length ? listed : [new URL('/sitemap.xml', start).href]).map((loc) => ({ loc }));
  const found: Candidate[] = [];

  for (let read = 0; read < MAX_SITEMAP_FILES && queue.length > 0; read++) {
    queue.sort(newestLast);
    const { loc } = queue.shift()!;
    try {
      const xml = parser.parse((await client.get(new URL(loc))).body) as SitemapXml;
      // A "sitemap index" lists more sitemaps; a normal sitemap lists pages.
      queue = queue.concat(xml.sitemapindex?.sitemap ?? []);
      for (const entry of xml.urlset?.url ?? []) {
        const link = URL.parse(entry.loc);
        if (!link || link.host !== start.host) continue;
        const points = score(link.href, interest);
        if (points > 0) found.push({ url: link.href, lastmod: String(entry.lastmod ?? ''), score: points });
      }
    } catch (error) {
      // A missing or broken sitemap is normal; anything unexpected is a bug.
      if (!(error instanceof ScrapeError) && !(error instanceof TypeError)) throw error;
    }
  }
  return found;
}
