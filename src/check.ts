/**
 * Checks whether a page may be scraped, without extracting anything.
 * Usage: npm run check -- <url>
 */
import { parseUrl } from './http.js';
import { PoliteClient } from './robots.js';
import { ScrapeError } from './types.js';

async function main(): Promise<void> {
  const input = process.argv[2];
  if (!input) {
    console.log('Usage: npm run check -- <url>');
    process.exitCode = 1;
    return;
  }

  const client = new PoliteClient();
  const url = parseUrl(input);
  const page = await client.get(url);
  const robots = await client.robotsFor(new URL(page.url));

  console.log(`ALLOWED  ${page.url}`);
  console.log(`Downloaded ${page.body.length} characters.`);
  console.log(`Sitemaps listed in robots.txt: ${robots.getSitemaps().length}`);
}

main().catch((error: unknown) => {
  if (error instanceof ScrapeError) {
    console.error(`NOT SCRAPED  [${error.reason}]  ${error.message}`);
  } else {
    console.error(error);
  }
  process.exitCode = 1;
});
