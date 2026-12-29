import type { Item } from './items'
import { isRetired } from './employee'
import type { Run, RunAsk } from './runs'
import { getRun, linkedItemIds, waitingRuns } from './runStore'
import { getBot, readItems } from './store'
import type { BotId } from './types'

// What tracked tasks wait for the user to decide. It is read from the task
// records each time, so there is no second copy that could say something else.

// Who the user talks to about a run: whoever asked for the whole task, because
// an employee in the middle of its own step can't answer or be told.
export function contactFor(run: Run): BotId | null {
  const parent = run.parentRunId ? getRun(run.parentRunId) : null
  return parent ? contactFor(parent) : run.requesterId
}

// ownerId: the employee in whose chat it is discussed.
export type TaskAsk = { runId: string; ask: RunAsk; ownerId: BotId; title: string }

export function taskAsks(): TaskAsk[] {
  return waitingRuns().flatMap(({ run }) => {
    if (!run.ask) return []
    const contact = contactFor(run)
    const asker = contact ? getBot(contact) : null
    return [{
      runId: run.id, ask: run.ask, ownerId: asker && !isRetired(asker) ? asker.id : run.employeeId,
      title: `${run.reason === 'missing_information' ? 'Answer questions about' : 'Decide on'}: ${run.brief.goal}`,
    }]
  })
}

// Tracked items, without those an older will-bot made for a task. The task
// itself says whether it still waits, also when its old item can't be closed.
export function ownItems(): Item[] {
  const items = readItems()
  const linked = items.length ? linkedItemIds() : new Set<string>()
  return items.filter((i) => !linked.has(i.id))
}
