# CLAUDE.md: Event Scraper

> A production-grade TypeScript scraper that takes **any website URL** and **any category**, and lists events that have **not been listed before**.

The author must **explain the code and every design choice to a reviewer**. Clarity matters as much as correctness.

---

## 1. Requirements

| Area | Requirement |
|---|---|
| Language | TypeScript (the reviewer expects it) |
| robots.txt | Use `robots-parser` from npm |
| Data source | No API: scrape the site's own pages |
| Input | URL and categories given at run time |
| Discovery | Use sitemaps and links on the site |
| Extraction | JSON-LD first, HTML as a fallback |
| Newness | Store events in a database; report new or changed ones |
| Politeness | At least 3 to 4 seconds between requests |
| Quality | Robust, production grade, impressive to demo |
| Delivery | A simple script to run, plus a web page interface |
| Documentation | Explain the code flow and the code in plain language |

**Deliberately left out:** AI features. They add cost and unpredictability, and were judged too much for this project.

## 2. Rules for writing code

**Always**
- Follow TypeScript best practices with `strict` mode on.
- Send every page request through `PoliteClient.get`, and every network call through `request`.
- Give each file one job, and keep functions small and readable.
- Report expected failures as `ScrapeError` with a reason the user can understand.
- Add or update a test for each behaviour change, then run `npm test`.

**Never**
- Use the `any` type.
- Shorten the request delay below 3 seconds.
- Ignore robots.txt, or work around blocks, logins or CAPTCHAs.
- Claim a site works without running it.

## 3. Working with the author

- Plan and discuss larger changes **before** writing code.
- Explain in plain language; compare with Angular where it helps (the author has worked with Angular and is new to writing scripts).
- Show the commands and progress in the terminal.
- When behaviour looks wrong on a real site, say what is known and what is only a guess.
- Once the project is done, the author wants to be **quizzed like a tough reviewer**: design choices, error handling, what was left out and why, and why there are several files. Let them try first, then give a clear answer they can repeat in their own words.

## 4. How it works

```
URL + categories
  -> robots.txt check        (robots.ts)
  -> find pages              (sitemap.ts)
  -> fetch politely          (http.ts)
  -> extract events          (extract.ts)
  -> match category and city (categories.ts)
  -> new, updated or seen?   (store.ts)
  -> print                   (cli.ts)
```

`pipeline.ts` runs these steps in order.

## 5. Files

| File | Job |
|---|---|
| `src/cli.ts` | Terminal entry point |
| `src/check.ts` | Only checks whether a page may be scraped |
| `src/server.ts` | Web server for the page |
| `web/app.ts`, `public/` | The web page: browser code, HTML and CSS |
| `src/pipeline.ts` | The steps of a run |
| `src/format.ts` | Shortens descriptions for the terminal |
| `src/robots.ts` | robots.txt checks and redirects |
| `src/http.ts` | Delay, retries, timeouts, size limit, private-address block |
| `src/sitemap.ts` | Choosing pages from links and sitemaps |
| `src/extract.ts` | Reading events from pages |
| `src/discover.ts` | Learns the site's categories |
| `src/categories.ts` | Word matching and city matching |
| `src/store.ts` | SQLite (`events.db`) and fingerprints |
| `src/logger.ts` | Log file (`logs/scraper.log`) |
| `src/types.ts` | Shared data shapes |
| `tests/` | Tests that need no live website |
| `dist/` | Build output; do not edit |

## 6. Commands

```bash
npm install     # first time only (Node 24)
npm test        # build and test
npm start       # web page at http://localhost:3000
npm run scrape -- <url> <categories> [--city name] [--pages 30] [--all]
npm run check -- <url>
```

`README.md` has ready-made examples.

## 7. Behaviour to remember

- The city is optional. It is ignored when the site's address already names it.
- With a city, pages clearly about another city are skipped.
- Categories are discovered from the site (`discover.ts`); there is no hand-written list. Do not add one.
- A word picks every site category containing it; unmatched words are searched as text.
- Events that have ended are hidden. Already listed events show only with `--all`.
- Results are limited by `--pages`, so they are not a complete list of a site's events.

## 8. Status

- [x] Terminal scraper: robots.txt, sitemaps, JSON-LD, categories, database
- [x] Web page interface
- [ ] JSON and CSV export
- [ ] `docs/CODE_WALKTHROUGH.md` and `docs/DECISIONS.md`
- [x] Reusing event pages the sitemap shows as unchanged (re-read after 7 days)
- [ ] Full scraper tried on Meetup

See `PLAN.md` for the design.

## 9. Test sites

`bangaloreinternationalcentre.org`, `district.in/events`, `meetup.com`. Use a small `--pages` value while testing. Check the terms of use for District and Meetup before going beyond a small demo.
