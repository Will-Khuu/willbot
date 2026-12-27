import { chatSummary, listBots, readItems, readRoutines } from './store'
import { avatarUrl, entryOf } from './marketplace'
import { pendingDecisions, viewBot } from './runtime'
import { contractOf } from './employee'
import { nextLabel, soonest } from './routines'
import type { BotView } from './types'

export function botViews(): BotView[] {
  const bots = listBots()
  const routines = readRoutines()
  const waiting = [
    // A card shows in the chat of the session it runs in, not the asking employee's.
    ...pendingDecisions().map((d) => d.ownerId),
    ...readItems().filter((i) => i.status === 'needs_you').map((i) => i.botId),
  ]
  const names = new Map(bots.map((b) => [b.id, b.name]))
  const now = new Date()
  return bots.map((b) => {
    const next = soonest(routines.filter((r) => r.botId === b.id))
    const entry = entryOf(b)
    return {
      ...viewBot(b, names, next && nextLabel(next, now), chatSummary(b.id)),
      needs: waiting.filter((id) => id === b.id).length,
      avatar: avatarUrl(entry),
      pluginMissing: b.template !== null && entry === null,
      contract: contractOf(b, bots, entry),
    }
  })
}
