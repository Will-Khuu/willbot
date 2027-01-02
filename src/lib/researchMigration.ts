import fs from 'node:fs'
import { entryOf } from './marketplace'
import { skillDir } from './skill'
import { getBot, holdSchedulerLock, isMigrated, markMigrated, readChat, setTemplate, updateBot, upsertChatItem } from './store'

export const RESEARCH_ID = 'research'
const MARK = 'research-playbooks'

// Every job text a release gave Research Bot before it had playbooks.
export const SHIPPED_RESEARCH_JOBS = [
  'Researches a topic on the web and writes a short brief with sources to its folder.',
  'Researches a topic on the web and writes a brief with sources to its folder. For anything beyond a quick lookup, uses the deep-research skill: plans first, runs parallel subagents scaled to the question (each with a clear goal, output format and limits), searches broad then narrow, and checks every citation before writing.',
]

let done = false

// Gives the starter Research Bot the playbooks that ship with will-bot, once.
// One that has playbooks of its own keeps them, and so does an edited job.
export function giveResearchPlaybooks(now: Date = new Date()): void {
  if (done) return
  // Without the playbooks there is nothing to give. The next start looks again.
  const entry = entryOf({ template: RESEARCH_ID })
  if (entry && !isMigrated(MARK)) {
    const bot = getBot(RESEARCH_ID)
    if (bot) {
      if (bot.template === null && !fs.existsSync(`${skillDir(bot)}/SKILL.md`)) setTemplate(bot.id, entry.id)
      if (getBot(RESEARCH_ID)?.template === entry.id) {
        if (SHIPPED_RESEARCH_JOBS.includes(bot.job)) updateBot(bot.id, { job: entry.job })
        if (readChat(bot.id).items.length === 0) upsertChatItem(bot.id, { kind: 'assistant', id: 'research-welcome', botId: bot.id, text: entry.welcome, welcome: true, at: now.toISOString() })
      }
    }
    markMigrated(MARK, now)
  }
  done = true
}

// At server start, and again once this server takes over the routines.
export function startResearch(): void {
  try {
    if (holdSchedulerLock()) giveResearchPlaybooks()
  } catch (e) {
    console.error('will-bot: could not give Research Bot its playbooks; will try again', e)
  }
}
