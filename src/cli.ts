/**
 * The simple script.
 * npm run scrape -- <url> [categories] [--city name] [--pages 30] [--all] [--list]
 * Leave the categories out to pick from the ones the site has.
 */
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { cityNames, isCitySite, normalise } from './categories.js';
import { discoverCategories, planSearch, type Category } from './discover.js';
import { columns, summarise } from './format.js';
import { parseUrl } from './http.js';
import { runScrape } from './pipeline.js';
import { PoliteClient } from './robots.js';
import { EventStore } from './store.js';
import { ScrapeError } from './types.js';

const USAGE = 'Usage: npm run scrape -- <url> [category[,category]] [--city name] [--pages 30] [--all] [--list]';

const splitList = (text: string) => text.split(',').map((c) => c.trim()).filter((c) => normalise(c));

function showCategories(catalogue: Category[]): void {
  if (catalogue.length === 0) {
    console.log('This site does not publish a category list. Type any word and it will be searched as text.');
    return;
  }
  console.log(`\nCategories on this site (${catalogue.length}):`);
  console.log(columns(catalogue.map((c, i) => `${i + 1}. ${c.name}`)));
}

/** Asks in the terminal. Returns nothing when there is no one to ask. */
async function ask(question: string): Promise<string[]> {
  if (!process.stdin.isTTY) return [];
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return splitList(await terminal.question(question));
  } finally {
    terminal.close();
  }
}

/** Reads the command line. Returns undefined when it does not make sense. */
function readOptions() {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: {
        city: { type: 'string' },
        pages: { type: 'string', default: '30' },
        all: { type: 'boolean', default: false },
        list: { type: 'boolean', default: false },
      },
    });
    // Join the words after the address, so `performing arts` works without quotes.
    const [url, ...words] = positionals;
    const categories = splitList(words.join(' '));
    const maxPages = Number(values.pages);
    if (!url || (words.length > 0 && categories.length === 0) || !Number.isInteger(maxPages) || maxPages < 1) {
      return undefined;
    }
    return { url, categories, city: values.city, maxPages, all: values.all, list: values.list };
  } catch {
    // parseArgs throws for unknown or incomplete options.
    return undefined;
  }
}

async function main(): Promise<void> {
  const options = readOptions();
  if (!options) {
    console.log(USAGE);
    process.exitCode = 1;
    return;
  }
  // Ask the site what categories it has, then match the user's words against them.
  const client = new PoliteClient();
  const start = parseUrl(options.url);
  const cities = options.city && !isCitySite(start.host, options.city) ? cityNames(options.city) : [];
  console.log('Reading the categories on this site...');
  const catalogue = await discoverCategories(client, start, cities);

  let typed = options.categories;
  if (options.list || typed.length === 0) showCategories(catalogue);
  if (options.list) return;
  if (typed.length === 0) typed = await ask('\nEnter numbers or names, separated by commas: ');
  if (typed.length === 0) {
    console.log(`\nNo category chosen.\n${USAGE}`);
    process.exitCode = 1;
    return;
  }

  const { chosen, unmatched, categories, categoryPages } = planSearch(catalogue, [], typed);
  if (chosen.length) console.log(`Site categories chosen: ${chosen.join(', ')}`);
  if (unmatched.length) console.log(`Not a category here, searching as text: ${unmatched.join(', ')}`);
  const request = { ...options, categories, categoryPages };

  const store = new EventStore();
  try {
    const summary = await runScrape(request, store, console.log, client);
    const shown = options.all ? summary.results : summary.results.filter((r) => r.status !== 'seen');

    console.log(`\n${summary.results.length} matching events, ${shown.length} shown.`);
    for (const event of shown) {
      console.log(`\n[${event.status.toUpperCase()}] ${event.title}`);
      console.log(`  When:  ${event.start}`);
      if (event.venue) console.log(`  Where: ${event.venue}`);
      console.log(`  About: ${summarise(event.description) || '(the page gives no description)'}`);
      console.log(`  Why:   ${event.matched}`);
      console.log(`  Link:  ${event.url}`);
    }
    console.log(
      `\nPages visited: ${summary.pagesVisited}, unchanged and not downloaded: ${summary.pagesReused}, ` +
        `skipped: ${summary.pagesFailed}.`,
    );
    if (summary.results.length === 0) {
      console.log(`Read ${summary.eventsFound} events, none upcoming and matching. Try a higher --pages or another word.`);
    } else if (shown.length === 0) {
      console.log('Nothing new since the last run. Add --all to see the matches again.');
    }
    if (summary.stoppedBecause) console.log(`Stopped early: ${summary.stoppedBecause}`);
  } finally {
    store.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof ScrapeError ? `NOT SCRAPED  [${error.reason}]  ${error.message}` : error);
  process.exitCode = 1;
});
