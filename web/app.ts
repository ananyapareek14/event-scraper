/** The browser side of the page. It only talks to our own server (src/server.ts). */
import type { Result, RunSummary } from '../src/types.js';

type Message =
  | { type: 'log'; message: string }
  | { type: 'error'; message: string }
  | { type: 'done'; summary: RunSummary };

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`The page has no #${id}`);
  return element as T;
}

const siteForm = byId<HTMLFormElement>('site-form');
const searchForm = byId<HTMLFormElement>('search-form');
const urlBox = byId<HTMLInputElement>('url');
const cityBox = byId<HTMLInputElement>('city');
const wordsBox = byId<HTMLInputElement>('words');
const filterBox = byId<HTMLInputElement>('filter');
const pagesBox = byId<HTMLInputElement>('pages');
const onlyNew = byId<HTMLInputElement>('only-new');
const categoryList = byId('categories');
const findButton = byId<HTMLButtonElement>('find');
const searchButton = byId<HTMLButtonElement>('search');
const stopButton = byId<HTMLButtonElement>('stop');
const statusLine = byId('status');
const progress = byId('progress');
const resultList = byId('results');

let results: Result[] = [];

/** Text is always set with textContent, so nothing scraped can become markup. */
function make(tag: string, textContent = '', className = ''): HTMLElement {
  return Object.assign(document.createElement(tag), { textContent, className });
}

function setStatus(message: string, isError = false): void {
  statusLine.textContent = message;
  statusLine.classList.toggle('error', isError);
}

function setBusy(busy: boolean, canStop = false): void {
  findButton.disabled = searchButton.disabled = busy;
  stopButton.hidden = !canStop;
  stopButton.disabled = false;
}

async function post(path: string, body: object): Promise<Response> {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const problem = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(problem.error ?? `The server answered ${response.status}.`);
  }
  return response;
}

function showCategories(names: string[]): void {
  categoryList.replaceChildren(
    ...names.map((name) => {
      const label = make('label');
      const box = Object.assign(document.createElement('input'), { type: 'checkbox', value: name });
      label.append(box, ` ${name}`);
      return label;
    }),
  );
  filterBox.value = '';
  filterBox.hidden = names.length === 0;
}

function formatDate(start: string): string {
  const date = new Date(start.length === 10 ? `${start}T00:00:00` : start);
  if (Number.isNaN(date.getTime())) return start;
  // Midnight is how sites write an all-day event.
  const time = start.length === 10 || start.includes('T00:00') ? undefined : 'short';
  return date.toLocaleString(undefined, { dateStyle: 'full', timeStyle: time });
}

function card(event: Result): HTMLElement {
  const item = make('article', '', 'card');
  const about = event.description.replace(/\\[nrt]/g, ' ').replace(/\\(['"])/g, '$1');
  item.append(
    make('span', event.status, `badge ${event.status}`),
    make('h3', event.title),
    make('p', formatDate(event.start), 'when'),
    make('p', event.venue ?? '', 'where'),
    make('p', about || 'The page gives no description.', 'about'),
    make('p', `Matched by ${event.matched}`, 'why'),
  );
  // Only web links: a scraped address could otherwise be a "javascript:" one.
  if (/^https?:\/\//i.test(event.url)) {
    const link = Object.assign(document.createElement('a'), { href: event.url, textContent: 'Open event page' });
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    item.append(link);
  }
  return item;
}

function showResults(): void {
  // New and updated first; within each group the server's date order is kept.
  const sorted = [...results].sort((a, b) => Number(a.status === 'seen') - Number(b.status === 'seen'));
  resultList.replaceChildren(...sorted.filter((r) => !onlyNew.checked || r.status !== 'seen').map(card));
}

function handle(message: Message): void {
  if (message.type === 'log') {
    progress.append(`${message.message}\n`);
    progress.scrollTop = progress.scrollHeight;
  } else if (message.type === 'error') {
    setStatus(message.message, true);
  } else {
    const { summary } = message;
    results = summary.results;
    showResults();
    const fresh = results.filter((r) => r.status !== 'seen').length;
    setStatus(
      `${results.length} matching events, ${fresh} new or updated. Pages visited: ${summary.pagesVisited}, ` +
        `unchanged: ${summary.pagesReused}, skipped: ${summary.pagesFailed}.` +
        (summary.stoppedBecause ? ` Stopped early: ${summary.stoppedBecause}` : ''),
    );
  }
}

/** Reads the server's answer line by line while it is still arriving. */
async function readLines(response: Response): Promise<void> {
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let finished = false;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    const lines = (buffer + value).split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines.filter(Boolean)) {
      const message = JSON.parse(line) as Message;
      finished ||= message.type !== 'log';
      handle(message);
    }
  }
  if (!finished) throw new Error('The connection ended before the search finished.');
}

async function withBusy(canStop: boolean, task: () => Promise<void>): Promise<void> {
  setBusy(true, canStop);
  try {
    await task();
  } catch (error) {
    setStatus(error instanceof Error ? error.message : String(error), true);
  } finally {
    setBusy(false);
  }
}

const site = () => ({ url: urlBox.value, city: cityBox.value });

siteForm.addEventListener('submit', (event) => {
  event.preventDefault();
  void withBusy(false, async () => {
    setStatus('Reading the categories on this site. This can take half a minute...');
    searchForm.hidden = true;
    const { categories } = (await (await post('/api/categories', site())).json()) as { categories: string[] };
    showCategories(categories);
    searchForm.hidden = false;
    setStatus(
      categories.length
        ? `${categories.length} categories found. Tick some, or type a word.`
        : 'This site does not publish a category list. Type a word to search for.',
    );
  });
});

// A changed address or city needs its own category list.
siteForm.addEventListener('input', () => (searchForm.hidden = true));

searchForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const categories = [...categoryList.querySelectorAll<HTMLInputElement>('input:checked')].map((box) => box.value);
  if (categories.length === 0 && !wordsBox.value.trim()) return setStatus('Choose a category or type a word.', true);
  void withBusy(true, async () => {
    results = [];
    showResults();
    progress.textContent = '';
    setStatus('Searching. Pages are read a few seconds apart, so this takes a while...');
    const body = { ...site(), categories, words: wordsBox.value, pages: Number(pagesBox.value) };
    await readLines(await post('/api/run', body));
  });
});

stopButton.addEventListener('click', () => {
  stopButton.disabled = true;
  setStatus('Stopping after the current page...');
  void post('/api/stop', {}).catch(() => setStatus('Could not reach the server to stop.', true));
});

filterBox.addEventListener('input', () => {
  const wanted = filterBox.value.trim().toLowerCase();
  for (const label of categoryList.querySelectorAll('label')) {
    label.hidden = !label.textContent!.toLowerCase().includes(wanted);
  }
});

onlyNew.addEventListener('change', showResults);
