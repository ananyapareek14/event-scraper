/**
 * Permission checks with `robots-parser`, and the only safe way to get a page.
 */
import robotsParser from 'robots-parser';
import { request, setCrawlDelay, USER_AGENT, type RawResponse } from './http.js';
import { ScrapeError, type Page } from './types.js';

type Robots = ReturnType<typeof robotsParser>;
type Request = (url: URL) => Promise<RawResponse>;

const MAX_REDIRECTS = 5;
const MAX_CRAWL_DELAY_S = 60;

/**
 * One instance per run. `send` defaults to the real network request and is
 * replaced in tests, much like injecting a mock service in Angular.
 */
export class PoliteClient {
  /** robots.txt rules for each site already visited. */
  private readonly rules = new Map<string, Robots>();
  private readonly send: Request;
  /** Pages already downloaded in this run, so none is requested twice. */
  private readonly pages = new Map<string, Page>();

  constructor(send: Request = request) {
    this.send = send;
  }

  /** Downloads and parses a site's robots.txt (once per site). */
  async robotsFor(url: URL): Promise<Robots> {
    const cached = this.rules.get(url.origin);
    if (cached) return cached;

    const robotsUrl = new URL('/robots.txt', url.origin);
    let target = robotsUrl;
    let response = await this.send(target);
    for (let hop = 0; hop < MAX_REDIRECTS && response.status >= 300 && response.status < 400 && response.location; hop++) {
      target = new URL(response.location, target);
      response = await this.send(target);
    }

    // RFC 9309: no file (4xx) means "allowed"; a broken server means "stop".
    let text = '';
    if (response.status === 200) {
      text = response.body;
    } else if (response.status === 429 || response.status < 400 || response.status >= 500) {
      throw new ScrapeError(
        'robots_unavailable',
        `Could not read ${robotsUrl.href} (HTTP ${response.status}), so the site was not scraped.`,
      );
    }

    const robots = robotsParser(robotsUrl.href, text);
    const delay = robots.getCrawlDelay(USER_AGENT);
    if (delay !== undefined && delay > MAX_CRAWL_DELAY_S) {
      // Waiting that long would look like a frozen script.
      throw new ScrapeError('robots_disallowed', `${url.host} asks for ${delay} seconds between requests, which is too slow to scrape.`);
    }
    setCrawlDelay(delay);
    this.rules.set(url.origin, robots);
    return robots;
  }

  /** Whether robots.txt lets us use this page. */
  async allows(url: URL): Promise<boolean> {
    return (await this.robotsFor(url)).isAllowed(url.href, USER_AGENT) !== false;
  }

  /** Fetches a page only if robots.txt allows it, checking every redirect too. */
  async get(start: URL): Promise<Page> {
    const saved = this.pages.get(start.href);
    if (saved) return saved;

    let url = start;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const robots = await this.robotsFor(url);
      if (robots.isAllowed(url.href, USER_AGENT) === false) {
        throw new ScrapeError('robots_disallowed', `${url.host} does not allow scraping ${url.pathname} (robots.txt).`);
      }

      const { status, body, location } = await this.send(url);
      if (status >= 300 && status < 400 && location) {
        url = new URL(location, url);
        continue;
      }
      if (status === 401 || status === 403 || status === 429) {
        throw new ScrapeError('refused', `${url.host} refused the request (HTTP ${status}). We do not try to get around this.`);
      }
      if (status < 200 || status >= 300) {
        throw new ScrapeError('http_error', `${url.href} returned HTTP ${status}.`);
      }
      const page = { url: url.href, body };
      this.pages.set(start.href, page);
      return page;
    }
    throw new ScrapeError('http_error', `${start.href} redirected too many times.`);
  }
}
