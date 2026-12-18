/**
 * Shared data shapes. If you know Angular, these are the same kind of
 * interfaces you would put in a `models` folder.
 */

/** Why a URL could not be fetched. Each value needs a different message. */
export type FailureReason =
  | 'invalid_url'
  | 'private_address'
  | 'robots_disallowed'
  | 'robots_unavailable'
  | 'refused'
  | 'http_error'
  | 'network_error'
  | 'too_large';

/** A failure we expect and can explain to the user. */
export class ScrapeError extends Error {
  readonly reason: FailureReason;

  constructor(reason: FailureReason, message: string) {
    super(message);
    this.name = 'ScrapeError';
    this.reason = reason;
  }
}

/** One event as read from a page. */
export interface EventItem {
  title: string;
  /** Date text exactly as the site wrote it, e.g. 2027-01-15T19:00:00+05:30 */
  start: string;
  end?: string;
  venue?: string;
  /** Venue plus address, used for the city filter. */
  location: string;
  description: string;
  url: string;
  /** Categories, keywords and event type that the site itself gives. */
  tags: string[];
}

export type EventStatus = 'new' | 'updated' | 'seen';

/** An event that matched the request, with its history. */
export interface Result extends EventItem {
  status: EventStatus;
  /** Why it matched, e.g. 'title: "painting"'. */
  matched: string;
}

export interface RunOptions {
  url: string;
  categories: string[];
  city?: string;
  maxPages: number;
  /** Category pages the user picked from the site's own list. These are read first. */
  categoryPages?: { name: string; url: string }[];
  /** Checked before each page; return true to end the run early and keep what was found. */
  shouldStop?: () => boolean;
}

export interface RunSummary {
  results: Result[];
  pagesVisited: number;
  pagesFailed: number;
  /** Pages not downloaded because the sitemap shows they have not changed. */
  pagesReused: number;
  /** Events read from those pages, before filtering. */
  eventsFound: number;
  /** Set when the run ended early. */
  stoppedBecause?: string;
}

/** A successfully downloaded page. */
export interface Page {
  /** The final address, after any redirects. */
  url: string;
  body: string;
}
