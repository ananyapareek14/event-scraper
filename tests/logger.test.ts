import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { configureLogger, logger } from '../src/logger.js';
import { runScrape } from '../src/pipeline.js';
import { PoliteClient } from '../src/robots.js';
import { EventStore } from '../src/store.js';

/** Runs `body` with the log pointed at a temporary file, and returns what was written. */
async function withLogFile(level: 'debug' | 'info', body: () => Promise<void> | void): Promise<string> {
  const folder = mkdtempSync(join(tmpdir(), 'log-'));
  const file = join(folder, 'nested', 'test.log');
  configureLogger({ file, level });
  try {
    await body();
    return readFileSync(file, 'utf8');
  } finally {
    configureLogger({ file: undefined, level: 'info' });
    rmSync(folder, { recursive: true, force: true });
  }
}

test('writes timestamped lines, creates the folder, and skips levels below the chosen one', async () => {
  const text = await withLogFile('info', () => {
    logger.debug('too detailed');
    logger.warn('first line\nsecond line');
  });
  assert.doesNotMatch(text, /too detailed/);
  assert.match(text, /^\d{4}-\d\d-\d\dT[\d:.]+Z WARN  first line second line\n$/);
});

test('a run records why an event has no description', async () => {
  const event = { '@type': 'Event', name: 'Comedy Night', startDate: '2099-01-15T10:00:00+05:30', url: 'https://example.com/e/1' };
  const html = `<script type="application/ld+json">${JSON.stringify([event])}</script>`;
  const client = new PoliteClient(async (url) =>
    url.pathname === '/robots.txt' ? { status: 404, body: '' } : { status: 200, body: html },
  );
  const store = new EventStore(':memory:');
  const text = await withLogFile('info', async () => {
    await runScrape({ url: 'https://example.com/', categories: ['comedy'], maxPages: 3 }, store, undefined, client);
  });
  store.close();
  assert.match(text, /Run started: https:\/\/example\.com\//);
  assert.match(text, /WARN\s+No description: "Comedy Night" https:\/\/example\.com\/e\/1 - its own page was not read/);
  assert.match(text, /Run finished: 1 matches \(1 without description\)/);
});
