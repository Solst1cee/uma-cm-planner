/**
 * node:sqlite, loaded so Vite leaves it alone: it strips the `node:` prefix, and
 * this module only exists with it.
 */
import { createRequire } from 'node:module';

export function loadSqlite(): typeof import('node:sqlite') {
  return createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
}
