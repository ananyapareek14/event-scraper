/**
 * The web page's server: npm start, then open http://localhost:3000
 * It only listens on this computer and runs one scrape at a time.
 */
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import { cityNames, isCitySite, normalise } from './categories.js';
import { discoverCategories, planSearch, type Category } from './discover.js';
import { parseUrl } from './http.js';
import { logger } from './logger.js';
import { runScrape } from './pipeline.js';
import { PoliteClient } from './robots.js';
import { EventStore } from './store.js';
import { ScrapeError } from './types.js';

const ROOT = join(import.meta.dirname, '..', '..');
const PORT = 3000;
const MAX_PAGES = 100;
const BUSY = 'Another search is running. Wait for it to finish, or stop it.';

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const list = (value: unknown) => (Array.isArray(value) ? value.map(text).filter(Boolean) : []);

/** The values a browser sent, checked. Nothing from a request is trusted as it arrives. */
export function readInput(body: unknown) {
  const input = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  const pages = Number(input.pages ?? 30);
  return {
    url: text(input.url),
    city: text(input.city) || undefined,
    maxPages: Number.isInteger(pages) ? Math.min(Math.max(pages, 1), MAX_PAGES) : 30,
    ticked: list(input.categories),
    typed: text(input.words).split(',').map((w) => w.trim()).filter((w) => normalise(w)),
  };
}

interface Discovery {
  key: string;
  client: PoliteClient;
  catalogue: Category[];
}

export function createApp(store: EventStore, newClient = () => new PoliteClient()) {
  const app = express();
  let busy = false;
  let stopRequested = false;
  /** The last category list, so the search that follows does not read it all again. */
  let last: Discovery | undefined;

  async function discover(url: string, city?: string): Promise<Discovery> {
    const start = parseUrl(url);
    const key = `${start.href}|${city ?? ''}`;
    if (last?.key === key) return last;
    const client = newClient();
    const cities = city && !isCitySite(start.host, city) ? cityNames(city) : [];
    return (last = { key, client, catalogue: await discoverCategories(client, start, cities) });
  }

  app.use((req, res, next) => {
    // Another website open in the same browser must not be able to drive this server.
    if (!['localhost', '127.0.0.1'].includes(req.hostname)) return void res.sendStatus(403);
    if (req.method === 'POST' && !req.is('application/json')) return void res.sendStatus(415);
    // Scraped text is data: the page may only run our own script.
    res.set('Content-Security-Policy', "default-src 'self'");
    next();
  });
  app.use(express.json({ limit: '20kb' }));
  app.use(express.static(join(ROOT, 'public')));
  app.get('/app.js', (_req, res) => res.sendFile(join(ROOT, 'dist', 'browser', 'web', 'app.js')));

  app.post('/api/categories', async (req, res) => {
    const { url, city } = readInput(req.body);
    if (busy) return void res.status(409).json({ error: BUSY });
    busy = true;
    try {
      console.log(`Reading the categories on ${url}`);
      logger.info(`Reading the categories on ${url}`);
      const { catalogue } = await discover(url, city);
      res.json({ categories: catalogue.map((c) => c.name) });
    } finally {
      busy = false;
    }
  });

  /** Answers with one JSON object per line, so the page can show progress as it happens. */
  app.post('/api/run', async (req, res) => {
    const input = readInput(req.body);
    if (busy) return void res.status(409).json({ error: BUSY });
    busy = true;
    stopRequested = false;
    // Closing the tab ends the run too.
    res.on('close', () => {
      if (!res.writableFinished) stopRequested = true;
    });
    const send = (message: object) => {
      if (!res.destroyed) res.write(`${JSON.stringify(message)}\n`);
    };
    const log = (message: string) => {
      console.log(message);
      send({ type: 'log', message });
    };
    try {
      res.set('Content-Type', 'application/x-ndjson');
      const { client, catalogue } = await discover(input.url, input.city);
      // A client remembers the pages it read, so it is used for one run only.
      last = undefined;
      const plan = planSearch(catalogue, input.ticked, input.typed);
      if (plan.categories.length === 0) return void send({ type: 'error', message: 'Choose a category or type a word.' });
      log(`Searching for: ${plan.categories.join(', ')}`);
      const options = {
        url: input.url,
        city: input.city,
        maxPages: input.maxPages,
        categories: plan.categories,
        categoryPages: plan.categoryPages,
        shouldStop: () => stopRequested,
      };
      send({ type: 'done', summary: await runScrape(options, store, log, client) });
    } catch (error) {
      if (error instanceof ScrapeError) logger.warn('Run stopped [' + error.reason + ']: ' + error.message);
      else {
        console.error(error);
        logger.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
      }
      send({ type: 'error', message: error instanceof ScrapeError ? error.message : 'Something went wrong. See the terminal.' });
    } finally {
      busy = false;
      res.end();
    }
  });

  app.post('/api/stop', (_req, res) => {
    stopRequested = true;
    logger.info('Stop requested from the web page');
    res.json({});
  });

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof ScrapeError) return void res.status(400).json({ error: error.message });
    // express.json() marks a badly formed request with a 4xx status.
    const status = error instanceof Error && 'status' in error ? Number(error.status) : 500;
    if (status >= 500) {
      console.error(error);
      logger.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
    }
    res.status(status).json({ error: status >= 500 ? 'Something went wrong. See the terminal.' : 'Bad request.' });
  });

  return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  createApp(new EventStore()).listen(PORT, '127.0.0.1', (error?: Error) => {
    if (error) {
      console.error(`Could not start on port ${PORT}: ${error.message}`);
      process.exit(1);
    }
    console.log(`Open http://localhost:${PORT} in your browser. Press Ctrl+C to stop.`);
  });
}
