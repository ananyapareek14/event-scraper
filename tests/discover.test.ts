import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addCityPages, categoryFromMenu, categoryFromUrl, chooseCategories, discoverCategories } from '../src/discover.js';
import { PoliteClient } from '../src/robots.js';

const list = ['art', 'fiction', 'non-fiction', 'performance-art'].map((name) => ({ name, pages: [] }));
const names = (typed: string[]) => chooseCategories(list, typed).chosen.map((c) => c.name);

test('a word picks every category containing it', () => {
  assert.deepEqual(names(['art']), ['art', 'performance-art']);
  assert.deepEqual(names(['Arts']), ['art', 'performance-art']);
});

test('"fiction" does not pick "non-fiction"', () => {
  assert.deepEqual(names(['fiction']), ['fiction']);
  assert.deepEqual(names(['non fiction']), ['non-fiction']);
});

test('numbers from the list work, and unknown words are reported', () => {
  assert.deepEqual(names(['3']), ['non-fiction']);
  assert.deepEqual(chooseCategories(list, ['knitting', '99']).unmatched, ['knitting', '99']);
});

test('reads the category name from the address shapes sites use', () => {
  const at = (path: string, cities: string[] = []) => categoryFromUrl(`https://example.com${path}`, cities);
  assert.equal(at('/events/category/non-fiction/'), 'non-fiction');
  assert.equal(at('/events/comedy-in-bengaluru-book-tickets', ['bengaluru']), 'comedy');
  assert.equal(at('/events/comedy-in-delhi-book-tickets', ['bengaluru']), undefined);
  assert.equal(at('/find/in--bangalore/technology/'), 'technology');
  assert.equal(at('/event/rain/'), undefined);
});

test('a menu link counts as a category only when its text matches the address', () => {
  assert.equal(categoryFromMenu('https://example.com/events/comedy/', 'Comedy'), 'comedy');
  assert.equal(categoryFromMenu('https://example.com/events/list/', 'List'), undefined);
  assert.equal(categoryFromMenu('https://example.com/events/comedy/', 'See all'), undefined);
});

test('learns categories from links and from the category sitemap', async () => {
  const site: Record<string, string> = {
    '/': '<a href="/events/category/film/">Film</a><a href="https://other.org/category/spam/">x</a>',
    '/sitemap.xml': '<sitemapindex><sitemap><loc>https://example.com/events_cat-sitemap.xml</loc></sitemap></sitemapindex>',
    '/events_cat-sitemap.xml': '<urlset><url><loc>https://example.com/events/category/dance/</loc></url></urlset>',
  };
  const client = new PoliteClient(async (url) => {
    const body = site[url.pathname];
    return body === undefined ? { status: 404, body: '' } : { status: 200, body };
  });
  const found = await discoverCategories(client, new URL('https://example.com/'), []);
  assert.deepEqual(found.map((c) => c.name), ['dance', 'film']);
});

test('a category without a city page gets one in the same shape as its neighbours', () => {
  const at = (path: string) => `https://example.com/events/${path}`;
  const found = new Map([
    ['music', new Set([at('music-in-bengaluru-book-tickets'), at('music/')])],
    ['comedy', new Set([at('comedy/')])],
  ]);
  addCityPages(found, ['bengaluru']);
  assert.deepEqual([...found.get('music')!], [at('music-in-bengaluru-book-tickets')]);
  assert.equal([...found.get('comedy')!][0], at('comedy-in-bengaluru-book-tickets'));
});
