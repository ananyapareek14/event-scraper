/** Remembers which events have been listed before, using Node's built-in SQLite. */
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { normalise } from './categories.js';
import type { EventItem, EventStatus } from './types.js';

/** Same site, title, start time and venue always give the same code. */
export function fingerprint(site: string, event: EventItem): string {
  const time = Date.parse(event.start);
  const parts = [site, normalise(event.title), Number.isNaN(time) ? event.start : time, normalise(event.venue ?? '')];
  return createHash('sha256').update(parts.join('|')).digest('hex');
}

/** `lastmod` is not always honest, so even an "unchanged" page is read again after this long. */
const RECHECK_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

export class EventStore {
  private readonly db: DatabaseSync;

  constructor(path = 'events.db') {
    this.db = new DatabaseSync(path);
    // Two runs at once: wait for the other one to finish writing instead of failing.
    this.db.exec('PRAGMA busy_timeout = 5000');
    this.db.exec(`CREATE TABLE IF NOT EXISTS events (
      fingerprint TEXT PRIMARY KEY, site TEXT, title TEXT, start TEXT, venue TEXT,
      url TEXT, first_seen TEXT, last_seen TEXT, category TEXT NOT NULL DEFAULT '')`);
    this.db.exec('CREATE TABLE IF NOT EXISTS pages (url TEXT PRIMARY KEY, lastmod TEXT, fetched_at TEXT, events TEXT)');

    // Databases made before the category column existed get it added, keeping their rows.
    const columns = this.db.prepare('PRAGMA table_info(events)').all();
    if (!columns.some((column) => column.name === 'category')) {
      this.db.exec("ALTER TABLE events ADD COLUMN category TEXT NOT NULL DEFAULT ''");
    }
  }

  /**
   * The events read from this page last time, if the sitemap says it has not changed since.
   * Returns nothing when the page must be downloaded.
   */
  unchangedPage(url: string, lastmod: string, now = new Date()): EventItem[] | undefined {
    const row = this.db.prepare('SELECT lastmod, fetched_at, events FROM pages WHERE url = ?').get(url);
    if (!row || String(row.lastmod) !== lastmod) return undefined;
    if (now.getTime() - Date.parse(String(row.fetched_at)) > RECHECK_AFTER_MS) return undefined;
    return JSON.parse(String(row.events)) as EventItem[];
  }

  /** Remembers what a downloaded page contained. */
  savePage(url: string, lastmod: string, events: EventItem[], now = new Date()): void {
    this.db
      .prepare('INSERT OR REPLACE INTO pages (url, lastmod, fetched_at, events) VALUES (?, ?, ?, ?)')
      .run(url, lastmod, now.toISOString(), JSON.stringify(events));
  }

  /**
   * Saves the event and says whether it is new, changed or already known.
   * `current` holds the fingerprints of every event found in this run.
   * `categories` are the requested categories that this event matched.
   */
  record(
    site: string,
    event: EventItem,
    current: ReadonlySet<string>,
    categories: string[] = [],
    now = new Date(),
  ): EventStatus {
    const id = fingerprint(site, event);
    const stamp = now.toISOString();
    const known = this.db.prepare('SELECT category FROM events WHERE fingerprint = ?').get(id);
    // Keep categories from earlier searches and add this one's, without repeats.
    const saved = String(known?.category ?? '').split(',');
    const category = [...new Set([...saved, ...categories.map(normalise)])].filter(Boolean).join(',');
    if (known) {
      this.db.prepare('UPDATE events SET last_seen = ?, category = ? WHERE fingerprint = ?').run(stamp, category, id);
      return 'seen';
    }

    // Changed means: an upcoming entry for this page and title has disappeared and this
    // one took its place. Two time slots that are both still listed are not a change.
    const earlier = this.db
      .prepare('SELECT fingerprint, start FROM events WHERE site = ? AND url = ? AND title = ?')
      .all(site, event.url, event.title);
    const changed = earlier.some(
      (row) => !current.has(String(row.fingerprint)) && Date.parse(String(row.start)) > now.getTime(),
    );

    this.db
      .prepare(
        `INSERT INTO events (fingerprint, site, title, start, venue, url, first_seen, last_seen, category)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, site, event.title, event.start, event.venue ?? '', event.url, stamp, stamp, category);
    return changed ? 'updated' : 'new';
  }

  close(): void {
    this.db.close();
  }
}
