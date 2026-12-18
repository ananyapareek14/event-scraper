/** Learns which categories a site has, so nothing about them is hand-written. */
import * as cheerio from 'cheerio';
import { XMLParser } from 'fast-xml-parser';
import { findWord } from './categories.js';
import type { PoliteClient } from './robots.js';
import { ScrapeError } from './types.js';

export interface Category {
  /** As the site writes it in its addresses, e.g. "non-fiction". */
  name: string;
  /** Pages that list this category. */
  pages: string[];
}

/** The address shapes sites use for category pages. A "place" is a city built into the address. */
const SHAPES: RegExp[] = [
  /\/(?:category|categories|genre|genres|topics)\/(?<name>[a-z0-9-]+)\/?$/,
  /\/(?<name>[a-z0-9-]+?)-in-(?<place>[a-z-]+)-book-tickets\/?$/,
  /\/find\/[a-z-]*--(?<place>[a-z-]+)\/(?<name>[a-z0-9-]+)\/?$/,
];

/** Sitemaps worth opening when looking for categories. */
const CATEGORY_SITEMAP = /categor|[_-]cat\b|[_-]cat[_-]|genre/i;
const MAX_SITEMAP_FILES = 6;

/** Returns the category an address lists, or undefined. Other cities' pages are ignored. */
export function categoryFromUrl(url: string, cities: string[]): string | undefined {
  const path = new URL(url).pathname.toLowerCase();
  for (const shape of SHAPES) {
    const found = shape.exec(path)?.groups;
    if (!found) continue;
    if (found.place && cities.length > 0 && !findWord(found.place, cities)) return undefined;
    return found.name;
  }
  return undefined;
}

/**
 * A menu link such as "Comedy" -> /events/comedy/. The link text must equal the address,
 * which keeps out pages like /events/upcoming-events/ or "See all".
 */
export function categoryFromMenu(url: string, text: string): string | undefined {
  const name = /^\/events\/([a-z]+)\/?$/.exec(new URL(url).pathname)?.[1];
  return name && text.trim().toLowerCase().startsWith(name) && !['list', 'month', 'today'].includes(name)
    ? name
    : undefined;
}

/**
 * Sites with "music-in-bengaluru" pages usually have "comedy-in-bengaluru" too, even when
 * they do not link to it. For a category without a city page, try the same address shape.
 * A wrong guess is just a page that gets skipped.
 */
export function addCityPages(byName: Map<string, Set<string>>, cities: string[]): void {
  if (cities.length === 0) return;
  const cityPage = SHAPES[1]!;
  const isLocal = (url: string) => cityPage.test(new URL(url).pathname);
  const example = [...byName].flatMap(([name, pages]) => [...pages].filter(isLocal).map((url) => ({ name, url })))[0];
  if (!example) return;
  for (const [name, pages] of byName) {
    const local = [...pages].filter(isLocal);
    // A city page is better than a general one, which lists events from everywhere.
    byName.set(name, new Set(local.length ? local : [example.url.replace(`/${example.name}-in-`, `/${name}-in-`), ...pages]));
  }
}

const parser = new XMLParser({ isArray: (name) => name === 'url' || name === 'sitemap' });

interface SitemapXml {
  sitemapindex?: { sitemap?: { loc: string }[] };
  urlset?: { url?: { loc: string }[] };
}

/** Addresses listed in the site's category sitemaps. */
async function fromCategorySitemaps(client: PoliteClient, start: URL): Promise<string[]> {
  const listed = (await client.robotsFor(start)).getSitemaps();
  const roots = listed.length ? listed : [new URL('/sitemap.xml', start).href];
  // Where a site has many sitemaps, only the ones about events or categories matter here.
  const relevant = roots.filter((loc) => /event/i.test(loc) || CATEGORY_SITEMAP.test(loc));
  const queue = relevant.length ? relevant : roots;
  const found: string[] = [];

  for (let read = 0; read < MAX_SITEMAP_FILES && queue.length > 0; read++) {
    const loc = queue.shift()!;
    try {
      const xml = parser.parse((await client.get(new URL(loc))).body) as SitemapXml;
      const children = (xml.sitemapindex?.sitemap ?? []).map((s) => s.loc).filter((l) => CATEGORY_SITEMAP.test(l));
      // Event category sitemaps first: a blog's categories are less useful.
      queue.unshift(...children.sort((a, b) => Number(/event/i.test(b)) - Number(/event/i.test(a))));
      found.push(...(xml.urlset?.url ?? []).map((entry) => entry.loc));
    } catch (error) {
      if (!(error instanceof ScrapeError) && !(error instanceof TypeError)) throw error;
    }
  }
  return found;
}

export async function discoverCategories(client: PoliteClient, start: URL, cities: string[]): Promise<Category[]> {
  const page = await client.get(start);
  const $ = cheerio.load(page.body);
  const links = $('a[href]')
    .toArray()
    .map((element) => ({ url: URL.parse($(element).attr('href') ?? '', page.url)?.href, text: $(element).text() }));

  const byName = new Map<string, Set<string>>();
  const mapped = (await fromCategorySitemaps(client, new URL(page.url))).map((url) => ({ url, text: '' }));
  for (const { url, text } of [...links, ...mapped]) {
    const link = url ? URL.parse(url) : null;
    if (!link || link.host !== new URL(page.url).host) continue;
    const name = categoryFromUrl(link.href, cities) ?? categoryFromMenu(link.href, text);
    if (name) byName.set(name, (byName.get(name) ?? new Set()).add(link.href));
  }
  addCityPages(byName, cities);
  return [...byName].map(([name, pages]) => ({ name, pages: [...pages] })).sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Turns what the user typed (numbers from the list, or words) into site categories.
 * Words that match no category are returned too, so they can be searched as text.
 */
export function chooseCategories(catalogue: Category[], typed: string[]): { chosen: Category[]; unmatched: string[] } {
  const chosen = new Set<Category>();
  const unmatched: string[] = [];
  for (const entry of typed) {
    const byNumber = /^\d+$/.test(entry) ? catalogue[Number(entry) - 1] : undefined;
    const matches = byNumber ? [byNumber] : catalogue.filter((c) => findWord(c.name, [entry]));
    if (matches.length === 0) unmatched.push(entry);
    matches.forEach((category) => chosen.add(category));
  }
  return { chosen: [...chosen], unmatched };
}

/** More than this many pages per category would use up the page limit. */
const MAX_CATEGORY_PAGES = 3;

/**
 * Turns a user's choice into what a run needs. Used by the terminal and the web page.
 * `ticked` are exact category names; `typed` are numbers or words.
 */
export function planSearch(catalogue: Category[], ticked: string[], typed: string[]) {
  const { chosen, unmatched } = chooseCategories(catalogue, typed);
  const all = [...new Set([...catalogue.filter((c) => ticked.includes(c.name)), ...chosen])];
  return {
    chosen: all.map((c) => c.name),
    unmatched,
    categories: [...all.map((c) => c.name), ...unmatched],
    categoryPages: all.flatMap((c) => c.pages.slice(0, MAX_CATEGORY_PAGES).map((url) => ({ name: c.name, url }))),
  };
}
