import { chatSummary, listBots, readRoutines } from './store'
import { avatarUrl, entryOf } from './marketplace'
import { viewBot } from './runtime'
import { nextLabel, soonest } from './routines'
import type { BotView } from './types'

export function botViews(): BotView[] {
  const bots = listBots()
  const routines = readRoutines()
  const names = new Map(bots.map((b) => [b.id, b.name]))
  const now = new Date()
  return bots.map((b) => {
    const next = soonest(routines.filter((r) => r.botId === b.id))
    const entry = entryOf(b)
    return {
      ...viewBot(b, names, next && nextLabel(next, now), chatSummary(b.id)),
      avatar: avatarUrl(entry),
      pluginMissing: b.template !== null && entry === null,
    }
  })
}
