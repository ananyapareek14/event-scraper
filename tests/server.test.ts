import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { PoliteClient } from '../src/robots.js';
import { createApp, readInput } from '../src/server.js';
import { EventStore } from '../src/store.js';
import type { RunSummary } from '../src/types.js';
import { configureLogger } from '../src/logger.js';

// Tests must not write to the real log file.
configureLogger({ file: undefined });

const event = { '@type': 'Event', name: 'Clay Day', startDate: '2099-01-15T10:00:00+05:30' };
const site: Record<string, string> = {
  '/': '<a href="/events/category/pottery/">Pottery</a>',
  '/events/category/pottery/': `<script type="application/ld+json">${JSON.stringify(event)}</script>`,
};
const fakeClient = () =>
  new PoliteClient(async (url) => {
    const body = site[url.pathname];
    return body === undefined ? { status: 404, body: '' } : { status: 200, body };
  });

async function withServer(use: (post: (path: string, body: string, type?: string) => Promise<Response>) => Promise<void>) {
  const store = new EventStore(':memory:');
  const server = createApp(store, fakeClient).listen(0, '127.0.0.1');
  await new Promise((done) => server.once('listening', done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await use((path, body, type = 'application/json') =>
      fetch(base + path, { method: 'POST', headers: { 'content-type': type }, body }),
    );
  } finally {
    server.close();
    store.close();
  }
}

test('checks what the browser sends', () => {
  const input = readInput({ url: ' a.com ', pages: 5000, words: 'art, ,jazz', categories: ['x', 7] });
  assert.deepEqual(input, { url: 'a.com', city: undefined, maxPages: 100, ticked: ['x'], typed: ['art', 'jazz'] });
  assert.equal(readInput(null).maxPages, 30);
});

test('lists categories, then streams a search for the ticked one', () =>
  withServer(async (post) => {
    const url = 'https://example.com/';
    const listed = await (await post('/api/categories', JSON.stringify({ url }))).json();
    assert.deepEqual(listed, { categories: ['pottery'] });

    const response = await post('/api/run', JSON.stringify({ url, categories: ['pottery'], pages: 3 }));
    const lines = (await response.text()).trim().split('\n').map((line) => JSON.parse(line));
    const last = lines.at(-1) as { type: string; summary: RunSummary };
    assert.equal(last.type, 'done');
    assert.deepEqual(last.summary.results.map((r) => [r.title, r.status]), [['Clay Day', 'new']]);
  }));

test('rejects requests another website could send, and bad input', () =>
  withServer(async (post) => {
    assert.equal((await post('/api/run', 'url=x', 'application/x-www-form-urlencoded')).status, 415);
    assert.equal((await post('/api/categories', '{broken')).status, 400);
    const bad = await post('/api/categories', JSON.stringify({ url: 'ftp://example.com' }));
    assert.equal(bad.status, 400);
    assert.match(((await bad.json()) as { error: string }).error, /not a valid web address/);
  }));
