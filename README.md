# Event Scraper

Finds events on a website by category, respects `robots.txt`, and lists only the ones not listed before.

## Run it in the terminal

Open a terminal in this folder (`D:\Downloads\RobotParser_Proj`). Node 24 is required.

**First time only:**

```
npm install
```

**Check that the project works** (no website needed, takes a few seconds):

```
npm test
```

**Search for events:**

```
npm run scrape -- https://bangaloreinternationalcentre.org/ art --pages 20
npm run scrape -- https://www.district.in/events/ art --city bangalore --pages 8
npm run scrape -- https://www.meetup.com/find/in--bangalore/technology/ tech --city bangalore --pages 8
```

The Meetup command has not been tried with the full scraper yet.

**Only check whether a page may be scraped:**

```
npm run check -- https://www.meetup.com/
```

## Choosing categories

Leave the categories out to see what the site offers and pick from the list:

```
npm run scrape -- https://bangaloreinternationalcentre.org/ --pages 25
```

Type the numbers or names, separated by commas. To only see the list, add `--list`.
A word picks every category that contains it: `art` picks `art` and `performance-art`.
A word that matches no category is searched in titles and descriptions instead.

## Command format

```
npm run scrape -- <url> [categories] [--city name] [--pages 30] [--all] [--list]
```

| Part | Meaning |
|---|---|
| `<url>` | The website or category page to start from |
| `<categories>` | One word, or several separated by commas with no spaces: `art,music`. In PowerShell put a list in quotes: `"art,music"` |
| `--city` | Optional. Keeps only events in that city |
| `--pages` | Optional. Most pages to visit (default 30) |
| `--all` | Optional. Also show events already listed before |

An event page that the sitemap shows as unchanged is not downloaded again. What it contained is reused from `events.db`, and it does not count towards `--pages`. It is read again after 7 days. To force a fresh read of everything, delete `events.db` (this also forgets which events were already listed).

Keep the `--` after `npm run scrape`. It passes what follows to the script.

## What to expect

- There are 3 to 4 seconds between requests, so 20 pages takes about two minutes.
- The first run shows matches as `NEW`. Running it again shows only new or changed events.
- To start over, delete `events.db`.
- If a site cannot be scraped, you see `NOT SCRAPED` with the reason.
- Events that have ended are never shown.
- Some events may show no description. Listing pages often name an event without one, and the description is on the event's own page, which costs one page of the `--pages` limit. If descriptions are missing, raise `--pages` (for example 16 or more). The log file says which events are affected and why.

## Log file

Every run adds lines to `logs/scraper.log` (time, level, message): the run's settings and result, each page read, retries and errors, and a warning for each matching event with no description.

| Setting | Effect |
|---|---|
| `LOG_LEVEL=debug` | Also log every request and every page read. Default is `info`. Others: `warn`, `error` |
| `LOG_FILE=path` | Write somewhere else |
| `LOG_FILE=off` | No log file |

In PowerShell: `$env:LOG_LEVEL='debug'; npm start`. Delete `logs/` any time to start fresh.

## Web interface

```
npm start
```

Then open <http://localhost:3000>. Press Ctrl+C in the terminal to stop the server.

1. Enter the website address (and a city, if you want one), then **Find categories**.
2. Tick categories, or type words, set a page limit and choose **Search events**.
3. Progress appears on the page and in the terminal. **Stop** ends the run after the current page and keeps what was found.

New and updated events are listed first. Tick **Show only new and updated events** to hide the rest.

The server listens only on this computer and runs one search at a time, so the delay between requests always holds. It shares `events.db` with the terminal script.

## How the code works

See [docs/CODE_WALKTHROUGH.md](docs/CODE_WALKTHROUGH.md) for the flow of a run, step by step, and what each file does.
