import { ownItems, taskAsks } from './asks'
import { chatSummary, listBots, listRetired, readRoutines } from './store'
import { avatarUrl, entryOf } from './marketplace'
import { pendingDecisions, viewBot } from './runtime'
import { contractOf } from './employee'
import { nextLabel, soonest } from './routines'
import type { BotView } from './types'

function needy(): string[] {
  try {
    return [...ownItems().filter((i) => i.status === 'needs_you').map((i) => i.botId), ...taskAsks().map((a) => a.ownerId)]
  } catch (e) {
    // The team stays usable. The dashboard says that it couldn't be read.
    console.error('will-bot: could not count what needs the user', e)
    return []
  }
}

// The team, then the retired employees. retiredAt tells them apart.
export function botViews(): BotView[] {
  const team = listBots()
  const bots = [...team, ...listRetired()]
  const routines = readRoutines()
  const waiting = [
    // A card shows in the chat of the session it runs in, not the asking employee's.
    ...pendingDecisions().map((d) => d.ownerId),
    ...needy(),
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
      contract: contractOf(b, team, entry),
    }
  })
}
