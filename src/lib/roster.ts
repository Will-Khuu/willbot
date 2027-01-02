import type { Bot, BotId, BotView } from './types'

type Row = Pick<Bot, 'id' | 'pinned'>

// Pinned employees come first; each group keeps the order the user gave it.
export function rosterOrder<T extends Row>(bots: readonly T[]): T[] {
  return [...bots.filter((b) => b.pinned), ...bots.filter((b) => !b.pinned)]
}

// A hidden employee is listed with the team only while it has something for the user.
export function inSidebar(bot: Pick<BotView, 'hidden' | 'needs'>, unread: boolean): boolean {
  return !bot.hidden || bot.needs > 0 || unread
}

// The team's order after dropping one employee just before or after another.
// Null when that changes nothing, or would move it into or out of the pinned group.
export function moveBeside(bots: readonly Row[], id: BotId, target: BotId, side: 'before' | 'after'): BotId[] | null {
  const rows = rosterOrder(bots)
  const moved = rows.find((b) => b.id === id)
  const beside = rows.find((b) => b.id === target)
  if (!moved || !beside || moved === beside || moved.pinned !== beside.pinned) return null
  const rest = rows.filter((b) => b !== moved)
  rest.splice(rest.indexOf(beside) + (side === 'after' ? 1 : 0), 0, moved)
  return rest.every((b, i) => b === rows[i]) ? null : rest.map((b) => b.id)
}

// The employee one place up or down, for moving by keyboard.
export function neighbour(bots: readonly Row[], id: BotId, step: -1 | 1): BotId | null {
  const rows = rosterOrder(bots)
  const at = rows.findIndex((b) => b.id === id)
  const next = at < 0 ? undefined : rows[at + step]
  return next && next.pinned === rows[at]!.pinned ? next.id : null
}

// ids put first in their order; employees it doesn't name, such as one hired meanwhile, follow.
export function applyOrder<T extends { id: BotId }>(bots: readonly T[], ids: readonly BotId[]): T[] {
  const place = (b: T) => (ids.includes(b.id) ? ids.indexOf(b.id) : ids.length)
  return bots.toSorted((a, b) => place(a) - place(b))
}
