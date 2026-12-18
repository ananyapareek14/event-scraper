/** Unusual inputs that have broken, or could break, a run. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchCategory, normalise } from '../src/categories.js';
import { extractEvents, hasEnded } from '../src/extract.js';
import { summarise } from '../src/format.js';
import { parseUrl, request } from '../src/http.js';
import { score } from '../src/sitemap.js';

const base = { title: 'Board meeting', start: '2099-01-01', location: '', description: '', url: 'u', tags: [] };
const page = (data: object) => `<script type="application/ld+json">${JSON.stringify(data)}</script>`;

test('keeps vowel marks, so different Kannada words stay different', () => {
  assert.notEqual(normalise('ಕಲೆ'), normalise('ಕಲ'));
});

test('a badly encoded address does not crash the run', () => {
  assert.doesNotThrow(() => score('https://example.com/events/100%-fun', { categories: ['art'], cities: [] }));
});

test('accepts a location written as plain text', () => {
  const html = page({ '@type': 'Event', name: 'Show', startDate: '2099-01-01', location: 'Town Hall, Bengaluru' });
  const [event] = extractEvents(html, 'https://example.com/e');
  assert.equal(event?.location, 'Town Hall, Bengaluru');
});

test('survives broken, empty and incomplete structured data', () => {
  const html = `<script type="application/ld+json">{oops</script>${page({ '@type': 'Event', name: 'No date' })}`;
  assert.deepEqual(extractEvents(html, 'https://example.com'), []);
  assert.deepEqual(extractEvents('', 'https://example.com'), []);
});

test('an unreadable date is never shown', () => {
  assert.equal(hasEnded({ ...base, start: 'next Friday' }), true);
});

test('rejects empty and nonsense addresses', () => {
  for (const typed of ['', '   ', 'not a url', 'file:///etc/passwd', 'javascript:alert(1)']) {
    assert.throws(() => parseUrl(typed), { reason: 'invalid_url' }, typed);
  }
});

test('never requests local or private addresses', async () => {
  const hosts = ['127.0.0.1', '10.0.0.1', '192.168.1.1', '169.254.169.254', '[::1]', '[::ffff:127.0.0.1]', '2130706433'];
  for (const host of hosts) {
    await assert.rejects(request(new URL(`http://${host}/`)), { reason: 'private_address' }, host);
  }
});

test('long descriptions are shortened at a word, and line-break codes removed', () => {
  assert.equal(summarise('one\\ntwo   three'), 'one two three');
  assert.equal(summarise("Sen\\'s poems"), "Sen's poems");
  assert.equal(summarise('alpha beta gamma', 12), 'alpha beta...');
  assert.equal(summarise(''), '');
});

test('"art" finds any category or title with that word, but not words containing those letters', () => {
  for (const title of ['Folk Art Evening', 'Arts Festival', 'Martial-arts demo']) {
    assert.ok(matchCategory({ ...base, title }, ['art']), title);
  }
  for (const title of ['Party night', 'Start-up meetup', 'Artisan market']) {
    assert.equal(matchCategory({ ...base, title }, ['art']), undefined, title);
  }
  assert.equal(matchCategory(base, ['!!!', '']), undefined);
});

