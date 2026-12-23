import fs from 'node:fs'
import { entryOf } from './marketplace'
import type { Bot } from './types'

// A marketplace employee's playbooks are in its plugin; anyone else's are in
// their folder. Plain string joins keep both out of Turbopack's build.
export function skillDir(bot: Pick<Bot, 'template' | 'folder'>): string {
  const entry = entryOf(bot)
  return entry ? `${entry.dir}/skills/playbooks` : `${bot.folder}/.claude/skills/playbooks`
}

export function listPlaybooks(bot: Pick<Bot, 'template' | 'folder'>): string[] {
  try {
    return fs.readdirSync(`${skillDir(bot)}/playbooks`).filter((f) => f.endsWith('.md')).sort()
  } catch {
    return []
  }
}
