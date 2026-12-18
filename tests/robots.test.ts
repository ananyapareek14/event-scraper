/** These tests use a fake network, so they need no live website and no waiting. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseUrl, type RawResponse } from '../src/http.js';
import { PoliteClient } from '../src/robots.js';

/** A pretend website: path -> response. Unknown paths return 404. */
function fakeSite(pages: Record<string, Partial<RawResponse>>) {
  return new PoliteClient(async (url) => ({ status: 404, body: '', ...pages[url.pathname] }));
}

const rules = { status: 200, body: 'User-agent: *\nDisallow: /private/' };
const at = (path: string) => new URL(path, 'https://example.com');

test('fetches an allowed page', async () => {
  const client = fakeSite({ '/robots.txt': rules, '/events': { status: 200, body: 'hello' } });
  assert.equal((await client.get(at('/events'))).body, 'hello');
});

test('refuses a disallowed page', async () => {
  const client = fakeSite({ '/robots.txt': rules });
  await assert.rejects(client.get(at('/private/x')), { reason: 'robots_disallowed' });
});

test('checks robots.txt again after a redirect', async () => {
  const client = fakeSite({ '/robots.txt': rules, '/go': { status: 302, location: '/private/x' } });
  await assert.rejects(client.get(at('/go')), { reason: 'robots_disallowed' });
});

test('treats a missing robots.txt as allowed', async () => {
  const client = fakeSite({ '/events': { status: 200, body: 'ok' } });
  assert.equal((await client.get(at('/events'))).body, 'ok');
});

test('stops when robots.txt gives a server error', async () => {
  const client = fakeSite({ '/robots.txt': { status: 503 } });
  await assert.rejects(client.get(at('/events')), { reason: 'robots_unavailable' });
});

test('reports a site that blocks scripts', async () => {
  const client = fakeSite({ '/robots.txt': rules, '/events': { status: 403 } });
  await assert.rejects(client.get(at('/events')), { reason: 'refused' });
});

test('accepts an address without https and rejects other schemes', () => {
  assert.equal(parseUrl('example.com').href, 'https://example.com/');
  assert.throws(() => parseUrl('ftp://example.com'), { reason: 'invalid_url' });
});
