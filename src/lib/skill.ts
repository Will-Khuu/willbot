import fs from 'node:fs'
import type { Bot } from './types'

// Plain string joins, like store.ts, keep employee folders out of Turbopack's build.
export function skillDir(bot: Bot): string {
  return `${bot.folder}/.claude/skills/playbooks`
}

export function listPlaybooks(bot: Bot): string[] {
  try {
    return fs.readdirSync(`${skillDir(bot)}/playbooks`).filter((f) => f.endsWith('.md')).sort()
  } catch {
    return []
  }
}
