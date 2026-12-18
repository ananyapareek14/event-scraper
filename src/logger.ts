/**
 * A small log file, so a run can be examined afterwards.
 * The terminal and the web page still show progress; this keeps the detail.
 * Like a logging service you would inject in Angular, but one shared instance is enough here.
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type Level = 'debug' | 'info' | 'warn' | 'error';

const ORDER: Record<Level, number> = { debug: 0, info: 1, warn: 2, error: 3 };

const isLevel = (value: string | undefined): value is Level => value !== undefined && value in ORDER;

interface Settings {
  /** Where lines are appended. `undefined` turns the file off (tests do this). */
  file: string | undefined;
  level: Level;
}

const settings: Settings = {
  file: process.env.LOG_FILE === 'off' ? undefined : (process.env.LOG_FILE ?? 'logs/scraper.log'),
  level: isLevel(process.env.LOG_LEVEL) ? process.env.LOG_LEVEL : 'info',
};

/** Changes where and how much is logged. Only the fields given are changed. */
export function configureLogger(change: Partial<Settings>): void {
  Object.assign(settings, change);
}

function write(level: Level, message: string): void {
  if (!settings.file || ORDER[level] < ORDER[settings.level]) return;
  const line = `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} ${message.replace(/\s*\n\s*/g, ' ')}\n`;
  try {
    mkdirSync(dirname(settings.file), { recursive: true });
    appendFileSync(settings.file, line);
  } catch {
    // A full disk or a locked file must never stop a scrape.
  }
}

export const logger = {
  debug: (message: string) => write('debug', message),
  info: (message: string) => write('info', message),
  warn: (message: string) => write('warn', message),
  error: (message: string) => write('error', message),
};
