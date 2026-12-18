import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { categoryOfPage, isCitySite, isOtherCity, matchCategory } from '../src/categories.js';
import { extractEvents, hasEnded } from '../src/extract.js';
import { runScrape } from '../src/pipeline.js';
import { PoliteClient } from '../src/robots.js';
import { EventStore, fingerprint } from '../src/store.js';
import { configureLogger } from '../src/logger.js';

// Tests must not write to the real log file.
configureLogger({ file: undefined });

const page = (data: object) => `<script type="application/ld+json">${JSON.stringify(data)}</script>`;
const event = {
  '@type': 'Event',
  name: 'Pottery Morning',
  startDate: '2099-01-15T10:00:00+05:30',
  location: { '@type': 'Place', name: 'City Hall', address: { addressLocality: 'Bengaluru' } },
};

test('reads an event from JSON-LD, even inside @graph', () => {
  const [found] = extractEvents(page({ '@graph': [event] }), 'https://example.com/e/1');
  assert.equal(found?.title, 'Pottery Morning');
  assert.equal(found?.venue, 'City Hall');
});

test('knows when an event is over', () => {
  const base = { title: 'x', location: '', description: '', url: '', tags: [] };
  assert.equal(hasEnded({ ...base, start: '2001-01-01' }), true);
  assert.equal(hasEnded({ ...base, start: '2099-01-01' }), false);
});

test('an event is new on the first run and seen on the second', async () => {
  const store = new EventStore(':memory:');
  const client = () =>
    new PoliteClient(async (url) =>
      url.pathname === '/events' ? { status: 200, body: page(event) } : { status: 404, body: '' },
    );
  const options = { url: 'https://example.com/events', categories: ['pottery'], city: 'bangalore', maxPages: 5 };
  const first = await runScrape(options, store, undefined, client());
  const second = await runScrape(options, store, undefined, client());
  assert.deepEqual([first.results[0]?.status, second.results[0]?.status], ['new', 'seen']);
  store.close();
});

test('two time slots are both new, but a moved event is "updated"', () => {
  const store = new EventStore(':memory:');
  const slot = (start: string) => ({ title: 'x', start, location: '', description: '', url: 'u', tags: [] });
  const record = (start: string, listed: string[]) =>
    store.record('s', slot(start), new Set(listed.map((l) => fingerprint('s', slot(l)))));

  const [a, b, moved] = ['2099-01-01T10:00:00Z', '2099-01-01T15:00:00Z', '2099-02-01T10:00:00Z'];
  assert.equal(record(a!, [a!, b!]), 'new');
  assert.equal(record(b!, [a!, b!]), 'new');
  assert.equal(record(moved!, [moved!]), 'updated');
  store.close();
});

test('a site named after the city needs no city filter', () => {
  assert.equal(isCitySite('bangaloreinternationalcentre.org', 'Bengaluru'), true);
  assert.equal(isCitySite('district.in', 'Bengaluru'), false);
});

test('reads an exhibition that only writes its dates as text', () => {
  const html = `<meta property="og:title" content="Pottery Fair - Big Hall | Big Hall">
    <meta property="og:site_name" content="Big Hall">
    <div class="event-date"> 12 Dec 2099 | 11:00 AM \u2014 13 Dec 2099 | 8:00 PM</div>`;
  const [found] = extractEvents(html, 'https://example.com/x');
  assert.deepEqual(
    [found?.title, found?.start, found?.end],
    ['Pottery Fair', '2099-12-12T11:00:00', '2099-12-13T20:00:00'],
  );
});

test('a listing page with many dates is not mistaken for one event', () => {
  const times = ['2099-01-01', '2099-01-02', '2099-01-03'].map((d) => `<time datetime="${d}"></time>`).join('');
  assert.deepEqual(extractEvents(`<meta property="og:title" content="Performing Arts">${times}`, 'u'), []);
  const written = [1, 2, 3].map((d) => `<span class="event-date">${d} Jan 2099</span>`).join('');
  assert.deepEqual(extractEvents(`<meta property="og:title" content="Events">${written}`, 'u'), []);
});

test('pages about another city are skipped', () => {
  const cities = ['bengaluru', 'bangalore'];
  const at = (path: string) => `https://example.com/events/${path}`;
  assert.equal(isOtherCity(at('comedy-in-hauz-khas-book-tickets'), cities), true);
  assert.equal(isOtherCity(at('open-mic-delhi-buy-tickets'), cities), true);
  assert.equal(isOtherCity(at('comedy-in-bengaluru-book-tickets'), cities), false);
  assert.equal(isOtherCity(at('open-mic-buy-tickets'), cities), false);
});

test('a category page gives its category to the events it lists', () => {
  assert.equal(categoryOfPage('https://example.com/events/comedy-in-bengaluru-book-tickets', ['comedy']), 'comedy');
  assert.equal(categoryOfPage('https://example.com/events/comedy-night-tickets', ['comedy']), undefined);
});

test('adds the category column to an older database and keeps its rows', () => {
  const folder = mkdtempSync(join(tmpdir(), 'events-'));
  const path = join(folder, 'old.db');
  const old = new DatabaseSync(path);
  old.exec(`CREATE TABLE events (fingerprint TEXT PRIMARY KEY, site TEXT, title TEXT, start TEXT,
    venue TEXT, url TEXT, first_seen TEXT, last_seen TEXT)`);
  const item = { title: 'x', start: '2099-01-01', location: '', description: '', url: 'u', tags: [] };
  old.prepare('INSERT INTO events (fingerprint, title) VALUES (?, ?)').run(fingerprint('s', item), 'x');
  old.close();

  const store = new EventStore(path);
  assert.equal(store.record('s', item, new Set(), ['Art']), 'seen');
  assert.equal(store.record('s', item, new Set(), ['music', 'art']), 'seen');
  store.close();

  const check = new DatabaseSync(path);
  assert.equal(check.prepare('SELECT category FROM events').get()?.category, 'art,music');
  check.close();
  rmSync(folder, { recursive: true });
});

test('every event on the wanted category page is visited before other listings', async () => {
  const html = (...paths: string[]) => paths.map((p) => `<a href="${p}">x</a>`).join('');
  const listed = [1, 2, 3, 4].map((n) => `/event/dance-${n}`);
  const site: Record<string, string> = {
    '/': html('/events/category/performance-art/', '/events/'),
    '/events/category/performance-art/': html(...listed),
    '/events/': html('/event/other-1', '/event/other-2'),
  };
  const visited: string[] = [];
  const client = new PoliteClient(async (url) => {
    visited.push(url.pathname);
    const body = site[url.pathname] ?? (url.pathname.startsWith('/event/') ? '' : undefined);
    return body === undefined ? { status: 404, body: '' } : { status: 200, body };
  });
  const store = new EventStore(':memory:');
  await runScrape({ url: 'https://example.com/', categories: ['performance-art'], maxPages: 6 }, store, undefined, client);
  assert.deepEqual(listed.filter((path) => !visited.includes(path)), []);
  store.close();
});

test('all chosen category pages are read before their events, and menu links are not followed', async () => {
  const visited: string[] = [];
  const site: Record<string, string> = {
    '/': '',
    '/events/category/art/': '<nav><a href="/events/">Events</a></nav><a href="/event/a">a</a>',
    '/events/category/dance/': '<a href="/event/b">b</a>',
  };
  const client = new PoliteClient(async (url) => {
    visited.push(url.pathname);
    return url.pathname === '/robots.txt' ? { status: 404, body: '' } : { status: 200, body: site[url.pathname] ?? '' };
  });
  const categoryPages = ['art', 'dance'].map((name) => ({ name, url: `https://example.com/events/category/${name}/` }));
  const store = new EventStore(':memory:');
  const options = { url: 'https://example.com/', categories: ['art', 'dance'], categoryPages, maxPages: 5 };
  await runScrape(options, store, undefined, client);
  const pages = visited.filter((path) => path.includes('event'));
  assert.deepEqual(pages, ['/events/category/art/', '/events/category/dance/', '/event/a', '/event/b']);
  store.close();
});

test('a page the sitemap shows as unchanged is not downloaded again, but its event is still listed', async () => {
  let lastmod = '2099-01-01';
  const visited: string[] = [];
  const client = () =>
    new PoliteClient(async (url) => {
      visited.push(url.pathname);
      if (url.pathname === '/sitemap.xml') {
        const entry = `<url><loc>https://example.com/event/pottery</loc><lastmod>${lastmod}</lastmod></url>`;
        return { status: 200, body: `<urlset>${entry}</urlset>` };
      }
      if (url.pathname === '/robots.txt') return { status: 404, body: '' };
      return { status: 200, body: url.pathname === '/event/pottery' ? page(event) : '' };
    });
  const store = new EventStore(':memory:');
  const options = { url: 'https://example.com/', categories: ['pottery'], maxPages: 5 };
  const downloads = () => visited.filter((path) => path === '/event/pottery').length;

  await runScrape(options, store, undefined, client());
  const second = await runScrape(options, store, undefined, client());
  assert.deepEqual([downloads(), second.pagesReused, second.results.length], [1, 1, 1]);

  lastmod = '2099-02-01';
  await runScrape(options, store, undefined, client());
  assert.equal(downloads(), 2);
  store.close();
});

test('a saved page is read again after a week', () => {
  const store = new EventStore(':memory:');
  store.savePage('u', 'm', [], new Date('2099-01-01'));
  assert.deepEqual(store.unchangedPage('u', 'm', new Date('2099-01-07')), []);
  assert.equal(store.unchangedPage('u', 'm', new Date('2099-01-09')), undefined);
  assert.equal(store.unchangedPage('u', 'changed', new Date('2099-01-02')), undefined);
  store.close();
});

test('a listing that names one event is read every time', async () => {
  let downloads = 0;
  const client = () =>
    new PoliteClient(async (url) => {
      if (url.pathname === '/sitemap.xml') {
        const entry = '<url><loc>https://example.com/events/</loc><lastmod>2099-01-01</lastmod></url>';
        return { status: 200, body: `<urlset>${entry}</urlset>` };
      }
      if (url.pathname === '/events/') downloads++;
      if (url.pathname === '/robots.txt') return { status: 404, body: '' };
      return { status: 200, body: url.pathname === '/events/' ? page({ ...event, url: '/event/pottery' }) : '' };
    });
  const store = new EventStore(':memory:');
  const options = { url: 'https://example.com/', categories: ['pottery'], maxPages: 2 };
  await runScrape(options, store, undefined, client());
  await runScrape(options, store, undefined, client());
  assert.equal(downloads, 2);
  store.close();
});

test('a description found on an event page fills the gap left by a listing page', async () => {
  const stub = { ...event, url: 'https://example.com/event/pottery' };
  const other = { ...event, name: 'Pottery Evening', url: 'https://example.com/event/evening' };
  const site: Record<string, string> = {
    '/': `${page([stub, other])}<a href="/event/pottery">Pottery Morning</a>`,
    '/event/pottery': page({ ...stub, description: 'Learn to throw a pot.' }),
  };
  const client = new PoliteClient(async (url) =>
    url.pathname === '/robots.txt' ? { status: 404, body: '' } : { status: 200, body: site[url.pathname] ?? '' },
  );
  const store = new EventStore(':memory:');
  const run = await runScrape({ url: 'https://example.com/', categories: ['pottery'], maxPages: 5 }, store, undefined, client);
  const morning = run.results.find((r) => r.title === 'Pottery Morning');
  assert.equal(morning?.description, 'Learn to throw a pot.');
  store.close();
});

test('with a small page limit, events that lack a description are read before the rest', async () => {
  const slot = (name: string, start: string, description = '') => ({
    '@type': 'Event',
    name,
    startDate: start,
    description,
    url: `https://example.com/event/${name}`,
  });
  const listing = page([
    slot('over', '2001-01-01T10:00:00Z'),
    slot('described', '2099-01-01T10:00:00Z', 'Already known.'),
    slot('bare', '2099-01-01T10:00:00Z'),
    slot('bare', '2099-01-02T10:00:00Z'),
  ]);
  const visited: string[] = [];
  const client = new PoliteClient(async (url) => {
    visited.push(url.pathname);
    if (url.pathname === '/robots.txt') return { status: 404, body: '' };
    return { status: 200, body: url.pathname === '/events/category/comedy/' ? listing : '' };
  });
  const store = new EventStore(':memory:');
  const categoryPages = [{ name: 'comedy', url: 'https://example.com/events/category/comedy/' }];
  // Start page + category page + one more: only one event page can be read.
  await runScrape({ url: 'https://example.com/', categories: ['comedy'], categoryPages, maxPages: 3 }, store, undefined, client);
  assert.deepEqual(visited.filter((path) => path.startsWith('/event/')), ['/event/bare']);
  store.close();
});
