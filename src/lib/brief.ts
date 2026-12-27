import os from 'node:os'
import path from 'node:path'
import { sha256 } from './artifacts'
import { DEFAULT_CRITERIA, NO_RULES, parseCriteria, parseRules, splitFrontmatter } from './checks'
import { loadRoleTables, resolvePlaybook } from './router'
import type { Brief } from './runs'
import { playbooksForRouter, readOrEmpty, skillDir } from './skill'
import type { Bot } from './types'

// What an employee's playbook and checklist ask of a tracked task.

export type Standards = Pick<Brief, 'playbook' | 'rules' | 'reviewGuide' | 'criteria'>

export const playbookFile = (bot: Bot, playbook: string) => `${skillDir(bot)}/playbooks/${playbook}`

// text is the playbook's, to try one that isn't in the file.
export function standardsFor(bot: Bot, playbook: string | null, text = playbook ? readOrEmpty(playbookFile(bot, playbook)) : ''): Standards {
  const verify = parseCriteria(readOrEmpty(`${skillDir(bot)}/verify.md`))
  return {
    playbook: playbook ? { file: playbook, text: splitFrontmatter(text).body.trim() } : null,
    rules: text ? parseRules(text) : NO_RULES,
    reviewGuide: verify.guide,
    criteria: verify.criteria.length ? verify.criteria : DEFAULT_CRITERIA,
  }
}

// Changes when the playbook's text or limits do, so results are never mixed between versions.
export function versionOf({ playbook, rules }: Pick<Brief, 'playbook' | 'rules'>): string {
  return sha256(JSON.stringify([playbook?.text ?? '', rules])).slice(0, 8)
}

export function draftModel(bot: Bot, playbook: string | null): string | undefined {
  if (!bot.router) return bot.model ?? undefined
  const row = playbooksForRouter(bot).find((p) => p.file === playbook)
  if (!row) return bot.model ?? undefined
  const { user, defaults } = loadRoleTables((file) => readOrEmpty(file) || null, path.join(os.homedir(), '.claude'))
  return resolvePlaybook(row, user, defaults).model
}
