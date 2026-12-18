# Event Scraper: Project Plan

Status: approved. The command-line scraper is built (page finding, extraction, category matching, database). The web page is built. Still to do: exports, documentation, and the `runs` table. Unchanged event pages are now reused (`pages` table).

## 1. Goal

A Node.js web app that takes **any website URL** and **one or more categories**, finds matching events, and reports only the ones it has **not listed before**.

### Requirements

| # | Requirement | How the plan meets it |
|---|---|---|
| R1 | Use `robots-parser` from npm | Every request is checked against the site's robots.txt first |
| R2 | No API, so scrape | Fetch pages and parse them |
| R3 | URL and categories given at run time | Entered in a web page form, nothing hard-coded per site |
| R4 | Use the sitemap | Main way of finding event pages |
| R5 | Use JSON-LD | Main way of reading event details |
| R6 | Show only new events | SQLite database of event fingerprints |
| R7 | At least 3 to 4 seconds between requests | One shared rate limiter for all requests |
| R8 | Robust, production grade | Section 6 |
| R9 | Explainable | Small modules and written documentation (section 8) |

## 2. Key terms

- **robots.txt**: a text file at the root of a site saying which paths automated clients may visit. It can also list sitemaps and a crawl delay. `robots-parser` reads this file. It does **not** download or scrape anything.
- **Sitemap**: an XML file listing a site's page URLs, often with a last-modified date (`lastmod`). A *sitemap index* is a sitemap that lists other sitemaps. A standard sitemap carries URLs and dates, not event descriptions, so those come from the pages themselves.
- **JSON-LD**: structured data inside `<script type="application/ld+json">` in a page. Many event sites publish it for search engines.

  ```json
  {
    "@context": "https://schema.org",
    "@type": "MusicEvent",
    "name": "Jazz Night",
    "startDate": "2027-01-15T19:00:00+05:30",
    "location": { "@type": "Place", "name": "City Hall" }
  }
  ```

- **Fingerprint**: a short code computed from an event's details (a hash). The same details always give the same code, so checking "have I listed this?" is one database lookup.

## 3. Code flow

```
URL + categories
      |
1. Validate input
      |
2. Fetch robots.txt ----> robots-parser: allowed? sitemaps? crawl delay?
      |
3. Read sitemap(s) ----> list of page URLs + lastmod
      |                  (no sitemap: follow links from the given page)
4. Choose pages --------> skip unchanged, rank likely event pages first, apply page limit
      |
5. Fetch each page -----> permission check, then wait, then download
      |
6. Extract events ------> JSON-LD first, HTML as fallback
      |
7. Filter by category, drop past events
      |
8. Fingerprint --------> in database? yes: skip. no: save.
      |
9. Show new events on the web page (export JSON, CSV)
```

## 3a. Test sites (checked 2026-12-17, a few pages each)

| Site | robots.txt | Where events are | Plan |
|---|---|---|---|
| bangaloreinternationalcentre.org | Only `/wp-admin/` blocked | `/event/...` pages had Event JSON-LD (one checked); sitemaps `tribe_events-sitemap1-5`; categories in page CSS classes (`tribe_events_cat-culture`). `/events_other/` pages and listing pages had no Event JSON-LD | Visit newest event pages; read category from the class; HTML fallback for `events_other` |
| district.in/events | URLs with `?` blocked | Sitemap has 7,182 event pages with JSON-LD, plus category-by-city pages (`music-in-bengaluru-book-tickets`) listing events in JSON-LD | Start from the category-city page, then visit event pages |
| meetup.com | Keyword, filter and feed URLs blocked | Event sitemaps have 15,000 URLs per file, worldwide. `/find/in--bangalore/technology/` is allowed and had JSON-LD events | Use city and category pages; do not crawl the event sitemaps |

Consequences for the design:
- Sitemap order is not enough. For large sites, first look for a **category listing page** that matches the request, then use the sitemap.
- The form needs an optional **city** field, since District and Meetup are organised by city.
- Before using District or Meetup beyond a small demo, read their terms of use. They have not been checked, and robots.txt permission does not cover them.

## 4. Design decisions

### 4.1 Finding pages
- Take sitemap locations from robots.txt, then try `/sitemap.xml`.
- Follow sitemap indexes and handle compressed (`.gz`) files.
- Use `lastmod` to skip pages unchanged since the last successful visit. `lastmod` is sometimes missing or wrong, so a missing date means "visit", and `--full` ignores the dates.
- If there is no usable sitemap, follow same-site links from the given URL, to a limited depth.

### 4.2 Matching categories
A category such as `music` is often not in the URL, so URLs only decide **what to visit first**. The final decision uses the page content:

1. JSON-LD event type (`MusicEvent`), keywords and subject fields
2. Breadcrumbs and page category tags
3. Title and description

A small, editable synonym list covers cases like `tech` and `technology`. Each result records why it matched.

### 4.3 Extracting events
- **JSON-LD**: handle `Event` and its subtypes, arrays, `@graph`, and broken JSON (log it and carry on).
- **HTML fallback**: microdata, Open Graph tags and `<time>` elements. This is best effort, and results are marked as lower confidence.

### 4.4 What "new" means
An event is new if it is **not already in the database** and **has not already ended**.

- Fingerprint = SHA-256 of site + normalised title + start date and time + venue. "Normalised" means lower case with extra spaces removed.
- A recurring event on a new date has a new fingerprint, so it is reported.
- The same event found on two pages of one site is reported once.
- If an event's page is already known but its date or venue changed, it is labelled **updated** instead of new.

### 4.5 Database
SQLite: a single file, no server. Three tables:

| Table | Holds |
|---|---|
| `events` | fingerprint, title, start, end, venue, category, source URL, first seen, last seen |
| `pages` | URL, `lastmod`, last visit, result |
| `runs` | time, inputs, counts of pages, new events and errors |

### 4.6 Politeness
- One request at a time, including robots.txt and sitemaps.
- Random wait of 3 to 4 seconds between requests. A longer `Crawl-delay` in robots.txt wins.
- An honest User-Agent naming the script.
- On "too many requests" (429), wait as told by the server. On repeated refusals (403, 429), stop the run.
- No attempts to get around blocks, logins or CAPTCHAs.

The delay lowers the risk of being blocked but cannot guarantee it. It also sets the run time: 100 pages takes about 6 minutes. The default page limit will be 100 (`--max-pages`), and later runs are shorter because unchanged pages are skipped.

## 5. Technology

| Purpose | Choice | Why |
|---|---|---|
| Language | TypeScript, strict mode | Expected by the reviewer; catches type mistakes before running |
| Runtime | Node.js 24 LTS | See the note below |
| robots.txt | `robots-parser` | Required |
| HTML parsing | `cheerio` | The Node counterpart of Beautiful Soup |
| Sitemap XML | `fast-xml-parser` | Small and reliable |
| Database | `node:sqlite` (built in) | Nothing to compile on Windows |
| HTTP | built-in `fetch` | No extra dependency |
| Web server | `express` | Widely known, so easy to explain |
| Page | HTML, CSS and TypeScript | No framework to explain |
| Tests | built-in `node:test` | No extra dependency |

**Setup needed:** this computer has Node 20.15.0. The current `cheerio` needs 20.18.1 or newer, and Node 20 no longer receives updates. Upgrade to Node 24 LTS before building.

## 6. Robustness

- Timeouts on every request, and a limit on download size.
- Up to 3 retries with increasing waits for network and server errors only.
- One bad page is logged and skipped; the run continues.
- robots.txt missing (404): crawling is allowed. Server error or unreachable: stop. This follows the robots.txt standard (RFC 9309).
- Progress is saved as it goes, so an interrupted run loses little.
- Clear error messages, log levels, and a summary at the end of each run.
- Tests run against saved sample files, so they need no live website.

## 7. Web interface

Started with `npm run build` then `npm start`, then opened in a browser at `http://localhost:3000`.

- **Form:** website URL, categories, city (optional), page limit.
- **Live progress:** pages found, pages visited, events so far, and errors, updated while the run is going (server-sent events). This matters because a run can take several minutes.
- **Results:** cards or a table of new and updated events, with a link to each source page and why it matched.
- **History and export:** past runs, and download as JSON or CSV.
- **Stop button:** ends a run and keeps what was saved.

Safety: the server listens only on this computer, runs one scrape at a time so the request delay holds, refuses URLs that point to local or private network addresses, and escapes all scraped text before showing it.

**Command line:** the reviewer asked for a simple script, so the same scraper also runs from the terminal (`src/cli.ts`). Stage 1 has `npm run check -- <url>`.

**New and old events (to be confirmed with the reviewer):** the web page shows all matching events with new ones highlighted at the top; the command line shows only new ones.

## 8. Files and documentation

```
src/
  types.ts        shared data shapes: event, run options, results
  cli.ts          terminal entry point
  server.ts       web server: start, stop, progress, results
  pipeline.ts     the steps in section 3, in order
  robots.ts       robots.txt checks
  http.ts         fetching, waiting, retries
  sitemap.ts      finding pages
  extract.ts      JSON-LD and HTML extraction
  categories.ts   category matching
  store.ts        database and fingerprints
  export.ts       JSON and CSV downloads
web/
  app.ts          form, live progress, results (compiled into public/)
public/
  index.html      the page
  style.css       appearance
tests/
docs/
  CODE_WALKTHROUGH.md   each file and function in plain language
  DECISIONS.md          why each choice was made, with likely questions and answers
README.md               setup and usage
```

The walkthrough is written after the code, so that it describes what was actually built.

## 9. Build order

1. TypeScript setup, shared types, rate-limited fetching, robots.txt checks
2. Sitemap reading
3. JSON-LD extraction and category matching
4. Database and new-event detection
5. Web interface, exports and HTML fallback
6. Tests, a trial on real sites, documentation

## 10. Limits to mention when presenting

"Any website" means any URL is accepted, not that every site will give results. It works best where there is a sitemap and JSON-LD. It may find little or nothing where:

- content appears only after JavaScript runs (a headless browser such as Playwright could be added later),
- robots.txt disallows the pages, or the site blocks scripts or needs a login,
- event details are only free text or images.

The script will say which of these it hit where it can tell. Check each target site's terms of use too, since robots.txt permission is not the same as permission under the terms.

## 11. Questions to settle before building

1. ~~Command line or web page?~~ Decided: web page.
2. Which two or three websites should it be tested on?
3. Should past events be hidden? (Plan assumes yes.)
4. ~~JavaScript or TypeScript?~~ Decided: TypeScript.
