/**
 * The only place that talks to the network.
 * Keeping it in one file guarantees that every request waits its turn.
 */
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { gunzipSync } from 'node:zlib';
import { logger } from './logger.js';
import { ScrapeError } from './types.js';

export const USER_AGENT = 'EventScraper/0.1';

const MIN_DELAY_MS = 3000;
const JITTER_MS = 1000;
const TIMEOUT_MS = 20_000;
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_ATTEMPTS = 3;
const MAX_RETRY_AFTER_S = 60;

/** Addresses on this computer or the local network, which we never fetch. */
const privateRanges = new BlockList();
privateRanges.addSubnet('0.0.0.0', 8);
privateRanges.addSubnet('10.0.0.0', 8);
privateRanges.addSubnet('127.0.0.0', 8);
privateRanges.addSubnet('169.254.0.0', 16);
privateRanges.addSubnet('172.16.0.0', 12);
privateRanges.addSubnet('192.168.0.0', 16);
privateRanges.addAddress('::1', 'ipv6');
privateRanges.addSubnet('fc00::', 7, 'ipv6');
privateRanges.addSubnet('fe80::', 10, 'ipv6');

/** Turns user text into a URL, accepting "example.com" without "https://". */
export function parseUrl(input: string): URL {
  const text = input.trim();
  try {
    const url = new URL(text.includes('://') ? text : `https://${text}`);
    if (url.protocol === 'http:' || url.protocol === 'https:') return url;
  } catch {
    // Fall through to the error below.
  }
  throw new ScrapeError('invalid_url', `"${input}" is not a valid web address.`);
}

async function assertPublicHost(url: URL): Promise<void> {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host)
    ? [{ address: host, family: isIP(host) }]
    : await lookup(host, { all: true }).catch(() => {
        throw new ScrapeError('network_error', `Could not find the site "${host}".`);
      });
  for (const { address, family } of addresses) {
    if (privateRanges.check(address, family === 6 ? 'ipv6' : 'ipv4')) {
      throw new ScrapeError('private_address', `"${host}" is a local or private address.`);
    }
  }
}

let delayMs = MIN_DELAY_MS;
let nextSlot = 0;

/** Honours a site's Crawl-delay, but never goes below our own minimum. */
export function setCrawlDelay(seconds: number | undefined): void {
  // Only ever slows down, so a redirect to another site cannot shorten the wait.
  delayMs = Math.max(delayMs, (seconds ?? 0) * 1000);
}

/** Waits until we are allowed to send the next request. */
async function waitForTurn(): Promise<void> {
  const now = Date.now();
  const startAt = Math.max(now, nextSlot);
  // Reserve the following slot before sleeping, so two callers cannot share one.
  nextSlot = startAt + delayMs + Math.random() * JITTER_MS;
  await sleep(startAt - now);
}

async function readLimited(response: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_BYTES) throw new ScrapeError('too_large', 'The page is larger than 10 MB.');
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  // Some sitemaps are .gz files. Every gzip file starts with these two bytes.
  const isGzip = bytes[0] === 0x1f && bytes[1] === 0x8b;
  return (isGzip ? gunzipSync(bytes, { maxOutputLength: 5 * MAX_BYTES }) : bytes).toString('utf8');
}

export interface RawResponse {
  status: number;
  body: string;
  /** Set only when the server redirects. */
  location?: string;
}

/**
 * Sends one request (plus retries). Redirects are NOT followed here, so that
 * the caller can check robots.txt before visiting the new address.
 */
export async function request(url: URL): Promise<RawResponse> {
  await assertPublicHost(url);

  for (let attempt = 1; ; attempt++) {
    await waitForTurn();
    const lastAttempt = attempt === MAX_ATTEMPTS;
    const began = Date.now();
    try {
      const response = await fetch(url, {
        redirect: 'manual',
        headers: { 'user-agent': USER_AGENT },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });

      logger.debug(`GET ${url.href} -> ${response.status} in ${Date.now() - began} ms (attempt ${attempt})`);

      // "Too many requests": wait as long as the server asks, within reason.
      const retryAfter = Number(response.headers.get('retry-after') ?? 10);
      if (response.status === 429 && !lastAttempt && retryAfter <= MAX_RETRY_AFTER_S) {
        logger.warn(`${url.host} said "too many requests"; waiting ${retryAfter} s before retrying`);
        await response.body?.cancel();
        await sleep(retryAfter * 1000);
        continue;
      }
      // Server errors are often temporary.
      if (response.status >= 500 && !lastAttempt) {
        logger.warn(`${url.href} gave HTTP ${response.status}; retrying`);
        await response.body?.cancel();
        await sleep(attempt * 2000);
        continue;
      }

      return {
        status: response.status,
        body: await readLimited(response),
        location: response.headers.get('location') ?? undefined,
      };
    } catch (error) {
      if (error instanceof ScrapeError) throw error;
      const detail = error instanceof Error ? error.message : String(error);
      logger.warn(`Request to ${url.href} failed (attempt ${attempt}): ${detail}`);
      if (lastAttempt) {
        throw new ScrapeError('network_error', `Could not reach ${url.host} (${detail}).`);
      }
      await sleep(attempt * 2000);
    }
  }
}
