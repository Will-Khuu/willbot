import fs from 'node:fs'
import path from 'node:path'
import { ENTRY_ID, EntrySchema, type CatalogCard, type CatalogEntry } from './catalog'
import type { Bot } from './types'

// The catalog ships with will-bot, which runs from its release folder. Plain
// string joins, like dataDir.ts, keep these folders out of Turbopack's build.
const APP_DIR = fs.realpathSync(process.cwd())
const at = (...parts: string[]): string => parts.join(path.sep)

export const MARKETPLACE_DIR = at(APP_DIR, 'marketplace')
export const KIT_DIR = at(APP_DIR, 'employee-kit')
export const PAGES_DIR = at(APP_DIR, 'report-pages')

export function entryIds(root: string = MARKETPLACE_DIR): string[] {
  try {
    return fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort()
  } catch {
    return []
  }
}

export function readEntry(root: string, id: string): CatalogEntry {
  const dir = at(root, id)
  const entry = EntrySchema.parse(JSON.parse(fs.readFileSync(at(dir, 'employee.json'), 'utf8')))
  return { ...entry, id, dir, hasAvatar: fs.existsSync(at(dir, 'avatar.png')) }
}

// One broken entry must not empty the gallery. The release checks catch it first.
function tryEntry(root: string, id: string): CatalogEntry | null {
  try {
    return readEntry(root, id)
  } catch (e) {
    console.error(`will-bot: skipped the marketplace employee ${id}`, e)
    return null
  }
}

export function listCatalog(root: string = MARKETPLACE_DIR): CatalogEntry[] {
  return entryIds(root).flatMap((id) => tryEntry(root, id) ?? [])
}

// The entry an employee was hired from. Null for custom employees and for a
// template that is no longer in the catalog.
export function entryOf(bot: Pick<Bot, 'template'>, root: string = MARKETPLACE_DIR): CatalogEntry | null {
  const id = bot.template
  if (id === null || !ENTRY_ID.test(id) || !fs.existsSync(at(root, id))) return null
  return tryEntry(root, id)
}

export function avatarUrl(entry: CatalogEntry | null): string | null {
  return entry?.hasAvatar ? `/api/marketplace/${entry.id}/avatar` : null
}

export function cardOf(entry: CatalogEntry, bots: readonly Pick<Bot, 'id' | 'template'>[]): CatalogCard {
  const { dir: _dir, hasAvatar: _hasAvatar, ...card } = entry
  return { ...card, avatar: avatarUrl(entry), hiredId: bots.find((b) => b.template === entry.id)?.id ?? null }
}
