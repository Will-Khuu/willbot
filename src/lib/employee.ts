import type { CatalogEntry } from './catalog'
import type { Bot, BotId } from './types'

// The part of an employee that work is given and judged by: what it answers
// for, what it must never do and who it reports to. Pure, so it can be tested
// without a session. Its job, model and folders are on the employee itself, and
// its playbooks and checklist in its skill folder.

// Its records stay readable, but nothing may start for it. store.ts also shows a
// retired employee as paused and leaves it out of the team.
export const isRetired = (bot: Pick<Bot, 'retiredAt'>): boolean => Boolean(bot.retiredAt)

export type Contract = { responsibilities: string[]; constraints: string[]; managerId: BotId | null }

// Everyone reports to the Chief unless the user picked someone else.
export function managerOf(bots: readonly Pick<Bot, 'id' | 'builtin' | 'managerId'>[], bot: Pick<Bot, 'id' | 'builtin' | 'managerId'>): BotId | null {
  if (bot.builtin === 'chief') return null
  return (bots.find((b) => b.id === bot.managerId && b.id !== bot.id) ?? bots.find((b) => b.builtin === 'chief'))?.id ?? null
}

export function contractOf(bot: Bot, bots: readonly Bot[], entry: Pick<CatalogEntry, 'responsibilities' | 'constraints'> | null): Contract {
  return { responsibilities: entry?.responsibilities ?? [], constraints: entry?.constraints ?? [], managerId: managerOf(bots, bot) }
}

// Why this employee can't report to that one, or null. null as manager means the Chief.
export function managerProblem(bots: readonly Bot[], bot: Bot, managerId: BotId | null): string | null {
  if (managerId === null) return null
  if (bot.builtin === 'chief') return 'The Chief of Staff reports to you.'
  const seen = new Set([bot.id])
  for (let at: BotId | null = managerId; at !== null;) {
    const manager = bots.find((b) => b.id === at)
    if (!manager) return 'There is no employee with that id.'
    if (seen.has(at)) return `${manager.name} would end up reporting to themself.`
    seen.add(at)
    at = managerOf(bots, manager)
  }
  return null
}

// What the contract adds to an employee's prompt. Empty when nothing was set,
// so an employee without one works exactly as before. Responsibilities are for
// whoever hands out work, and the job already tells the employee.
export function contractLines(bot: Pick<Bot, 'managerId'>, contract: Contract, nameOf: (id: BotId) => string | undefined): string[] {
  const manager = bot.managerId !== null && contract.managerId === bot.managerId ? nameOf(bot.managerId) : undefined
  return [
    ...(manager ? [`You report to ${JSON.stringify(manager)}.`] : []),
    ...(contract.constraints.length ? ['Rules of your job that always hold:', ...contract.constraints.map((c) => `- ${c}`)] : []),
  ]
}
