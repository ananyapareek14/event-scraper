/** The whole run, in order. Both the command line and (later) the web page use this. */
import { categoryOfPage, cityNames, findWord, isCitySite, matchCategory } from './categories.js';
import { extractEvents, hasEnded } from './extract.js';
import { parseUrl } from './http.js';
import { logger } from './logger.js';
import { PoliteClient } from './robots.js';
import { fromSitemaps, linksFrom, nextPage, type Candidate, type Interest } from './sitemap.js';
import { fingerprint, type EventStore } from './store.js';
import { ScrapeError, type EventItem, type RunOptions, type RunSummary } from './types.js';

const MAX_REFUSALS_IN_A_ROW = 3;
const LINKS_PER_LISTING = 30;

const samePage = (a: string, b: string) => a.replace(/\/$/, '') === b.replace(/\/$/, '');

export async function runScrape(
  options: RunOptions,
  store: EventStore,
  show: (message: string) => void = () => {},
  client = new PoliteClient(),
): Promise<RunSummary> {
  // Every progress message goes to the caller (terminal or web page) and to the log file.
  const log = (message: string): void => {
    show(message);
    logger.info(message);
  };
  const start = parseUrl(options.url);
  logger.info(
    `Run started: ${options.url} categories=[${options.categories.join(', ')}] city=${options.city ?? '-'} pages=${options.maxPages}`,
  );
  const site = start.host.replace(/^www\./, '');
  const interest: Interest = {
    categories: options.categories,
    cities: options.city && !isCitySite(site, options.city) ? cityNames(options.city) : [],
  };

  // 1. The page the user gave. If this is blocked, the error goes to the caller.
  log(`Reading ${start.href}`);
  const first = await client.get(start);

  // 2. Find more pages. Links the site shows today come first, because they lead to
  //    upcoming events. The sitemap also holds years of old pages, so it comes second.
  const byPriority = (a: Candidate, b: Candidate) => b.score - a.score || b.lastmod.localeCompare(a.lastmod);
  log('Looking for event pages...');
  const linked = linksFrom(first.body, first.url, interest).sort(byPriority);
  // Old pages outnumber current ones, so in the sitemap the recently updated come first.
  const day = (c: Candidate) => c.lastmod.slice(0, 10);
  const mapped = (await fromSitemaps(client, new URL(first.url), interest)).sort(
    (a, b) => day(b).localeCompare(day(a)) || b.score - a.score,
  );
  // The page listing exactly what was asked for (category, and city if given) goes first.
  const picked = (options.categoryPages ?? []).map((c) => c.url);
  const isWanted = (url: string) =>
    picked.includes(url) ||
    (categoryOfPage(url, interest.categories) !== undefined &&
      (interest.cities.length === 0 || findWord(new URL(url).pathname, interest.cities) !== undefined));
  const wanted = [...picked, ...[...linked, ...mapped].map((c) => c.url).filter(isWanted)];
  const live = [...wanted, ...linked.map((c) => c.url)];
  // The chosen category pages, then the events they list. Nothing may jump ahead of these.
  const priority: string[] = [...picked, ...(isWanted(first.url) ? linked.map((c) => c.url) : [])];
  const inCity = (event: EventItem) =>
    !interest.cities.length || !event.location || findWord(event.location, interest.cities) !== undefined;
  const archive = mapped.map((c) => c.url);
  // When each page last changed, according to the sitemap.
  const lastmods = new Map(mapped.filter((c) => c.lastmod).map((c) => [c.url, c.lastmod]));
  log(`Found ${new Set([...live, ...archive]).size} possible pages; visiting up to ${options.maxPages}.`);

  // 3. Visit pages one at a time and collect events.
  const events = new Map<string, EventItem>();
  const collect = (onPage: EventItem[], url: string): void => {
    // Events on a category page belong to that category, even if their titles do not say so.
    const picked = options.categoryPages?.find((c) => c.url === url)?.name;
    const pageCategory = picked ?? categoryOfPage(url, interest.categories);
    for (const event of onPage) {
      if (pageCategory) event.tags.push(pageCategory);
      const id = fingerprint(site, event);
      const existing = events.get(id);
      if (existing) {
        existing.tags = [...new Set([...existing.tags, ...event.tags])];
        // A listing page often names an event without its description; the event's own page has it.
        existing.description ||= event.description;
        existing.end ??= event.end;
        existing.venue ??= event.venue;
        existing.location ||= event.location;
      } else events.set(id, event);
    }
  };

  collect(extractEvents(first.body, first.url), first.url);
  let pagesVisited = 1;
  let pagesFailed = 0;
  let pagesReused = 0;
  let refusals = 0;
  let stoppedBecause: string | undefined;

  const visited = new Set([start.href, first.url]);
  /** Pages that were really read (or reused), unlike pages that failed. */
  const readOk = new Set(visited);
  let turn = 0;
  while (priority.length + live.length + archive.length > 0 && pagesVisited < options.maxPages) {
    if (options.shouldStop?.()) {
      stoppedBecause = 'You stopped the run.';
      break;
    }
    // Every third page comes from the sitemap, so live links cannot use up the whole limit.
    const fromArchive = priority.length === 0 && turn++ % 3 === 2;
    const url = (priority.shift() ??
      (fromArchive ? (archive.shift() ?? live.shift()) : (live.shift() ?? archive.shift())))!;
    if (visited.has(url)) continue;
    visited.add(url);
    try {
      // Listing pages are always read, because the links on them change.
      const lastmod = isWanted(url) ? undefined : lastmods.get(url);
      const saved = lastmod ? store.unchangedPage(url, lastmod) : undefined;
      // A reused page costs no request, so it does not count towards the page limit.
      if (saved && (await client.allows(new URL(url)))) {
        collect(saved, url);
        readOk.add(url);
        pagesReused++;
        log(`Unchanged since last run: ${url}`);
        continue;
      }
      const page = await client.get(new URL(url));
      readOk.add(url);
      const onPage = extractEvents(page.body, page.url);
      logger.debug(`Read ${page.url}: ${onPage.length} events, ${onPage.filter((e) => !e.description).length} without description`);
      // Only an event's own page is safe to reuse, not a listing that happens to name one event.
      // It is saved before collect() adds this search's categories to it.
      if (lastmod && onPage.length === 1 && samePage(onPage[0]!.url, url)) store.savePage(url, lastmod, onPage);
      collect(onPage, page.url);
      const more = nextPage(page.body, page.url);
      if (isWanted(url)) {
        // A category page that names its events tells us which are in the city.
        // Pages that can still fill a gap go first: upcoming events without a description.
        // Ended events are never shown, so reading their pages would waste the page limit.
        const needsPage = (event: EventItem) => Number(Boolean(event.description));
        const listed = onPage.length
          ? onPage
              .filter((event) => inCity(event) && !hasEnded(event))
              .sort((a, b) => needsPage(a) - needsPage(b))
              .map((event) => event.url)
          : linksFrom(page.body, page.url, interest, true).sort(byPriority).map((c) => c.url);
        // An event with several time slots appears several times with the same link.
        const follow = [...new Set(listed)].filter((link) => URL.parse(link)?.host === start.host && !visited.has(link));
        priority.push(...follow.slice(0, LINKS_PER_LISTING), ...(more ? [more] : []));
      } else if (onPage.length !== 1) {
        // Anything but exactly one event suggests a listing page: follow its links next.
        const next = linksFrom(page.body, page.url, interest).filter((c) => !visited.has(c.url));
        live.unshift(...next.sort(byPriority).slice(0, LINKS_PER_LISTING).map((c) => c.url), ...(more ? [more] : []));
      }
      pagesVisited++;
      refusals = 0;
      log(`[${pagesVisited}/${options.maxPages}] ${url}`);
    } catch (error) {
      if (!(error instanceof ScrapeError)) throw error;
      pagesFailed++;
      log(`Skipped: ${error.message}`);
      refusals = error.reason === 'refused' ? refusals + 1 : 0;
      if (refusals >= MAX_REFUSALS_IN_A_ROW) {
        stoppedBecause = 'The site kept refusing our requests.';
        break;
      }
    }
  }

  // 4. Filter, then 5. compare with the database.
  const results: RunSummary['results'] = [];
  const current = new Set(events.keys());
  for (const event of events.values()) {
    if (hasEnded(event)) continue;
    // An event with no location at all is kept: we cannot tell where it is.
    if (!inCity(event)) continue;
    const matched = matchCategory(event, options.categories);
    if (!matched) continue;
    const categories = options.categories.filter((category) => matchCategory(event, [category]));
    results.push({ ...event, matched, status: store.record(site, event, current, categories) });
  }
  results.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));

  // Say why each description is missing: its own page was never read, or it really has none.
  const readPages = new Set([...readOk].map((page) => page.replace(/\/$/, '')));
  for (const event of results.filter((r) => !r.description)) {
    const own = readPages.has(event.url.replace(/\/$/, ''));
    logger.warn(
      `No description: "${event.title}" ${event.url} - ` +
        (own ? 'its own page was read and gave none' : 'its own page was not read in this run (raise --pages)'),
    );
  }
  logger.info(
    `Run finished: ${results.length} matches (${results.filter((r) => !r.description).length} without description), ` +
      `${pagesVisited} pages read, ${pagesReused} reused, ${pagesFailed} failed${stoppedBecause ? `, stopped: ${stoppedBecause}` : ''}`,
  );
  return { results, pagesVisited, pagesReused, pagesFailed, eventsFound: events.size, stoppedBecause };
}
