import fs from 'node:fs'
import { entryOf } from './marketplace'
import type { Playbook } from './router'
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

export const readOrEmpty = (file: string): string => {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

const WHEN_MAX = 200

// What the model router needs to know about each playbook. SKILL.md's table
// row for a playbook says which requests it is for; without one, its title does.
export function playbooksForRouter(bot: Pick<Bot, 'template' | 'folder'>): Playbook[] {
  const files = listPlaybooks(bot)
  if (files.length === 0) return []
  const dir = skillDir(bot)
  const rows = readOrEmpty(`${dir}/SKILL.md`).split(/\r?\n/).filter((l) => l.trimStart().startsWith('|'))
  return files.map((file) => {
    const text = readOrEmpty(`${dir}/playbooks/${file}`)
    const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? ''
    const role = /^role:[ \t]*["']?(.+?)["']?[ \t]*\r?$/m.exec(head)?.[1]?.toLowerCase() ?? null
    const row = rows.find((l) => l.includes(`playbooks/${file}`))?.split('|')[1]?.trim()
    const title = /^#[ \t]+(.+)$/m.exec(text)?.[1]?.trim()
    return { file, when: (row || title || file).slice(0, WHEN_MAX), role }
  })
}
