import { localToday, type Item } from './items'
import type { Routine } from './routines'
import { REASON_WORDS, type Run, type Step } from './runs'
import type { ApprovalItem, Bot, BotId, QuestionItem } from './types'
import { askOf, latestArtifact, openFailures, openQuestions } from './workflow'

// What the dashboard shows, worked out from records that already exist. Pure:
// shared by the server, which reads the records, and the page.

// approval, plan, question: a live request in a chat. draft: a tracked task's
// file to approve or change. answers: a tracked task with open questions.
// blocked: a tracked task that can't go on as it is. item: an ordinary tracked item.
export type DecisionKind = 'approval' | 'plan' | 'question' | 'draft' | 'answers' | 'blocked' | 'item'

export type Decision = {
  // `card:<id>`, `run:<id>` or `item:<id>`: what makes a decision one decision.
  key: string
  kind: DecisionKind
  id: string
  // The employee asking or doing the work, and the chat where it is discussed.
  botId: BotId
  chatId: BotId
  title: string
  // The recorded reason or next step, never one made up.
  detail: string | null
  due: string | null
  since: string
  link: string | null
}

export type Commitment = {
  id: string
  botId: BotId
  title: string
  detail: string | null
  link: string | null
  since: string
  // A local date: the due date if one was set, else when the employee checks back.
  followUp: string | null
  // Whether followUp is a date someone set.
  dated: boolean
  isDue: boolean
}

// Figures of a report that matches its export right now. hours is null when
// none are known; hoursUnknown counts ready jobs without hours.
export type ReportPreview = {
  overdue: number
  ready: number
  blocked: number
  inProgress: number
  readyHours: number | null
  hoursUnknown: number
  pulled: string
  synthetic: boolean
}

export type Deliverable = {
  runId: string
  botId: BotId
  chatId: BotId
  title: string
  file: string
  finishedAt: string
  // Accepted by the user though not everything passed.
  exceptions: boolean
  report: { ok: true; preview: ReportPreview } | { ok: false; problem: string } | null
}

export type Work = {
  runId: string
  botId: BotId
  chatId: BotId
  title: string
  status: 'queued' | 'running' | 'waiting_child' | 'waiting_human' | 'failed'
  // One plain line on what is happening now.
  line: string
  since: string
  children: Work[]
}

export type NextRoutine = { id: string; botId: BotId; name: string; at: string }

export type PastDecision = { runId: string; botId: BotId; title: string; decision: 'accept' | 'revise' | 'answer'; at: string }

export type DashboardData = {
  // Sorted: overdue, then nearest due date, then longest open. Its length is the badge.
  decisions: Decision[]
  commitments: Commitment[]
  // Newest first, bounded.
  deliverables: Deliverable[]
  work: Work[]
  routines: NextRoutine[]
  recent: PastDecision[]
}

// A live request, with its card from the chat it is in. Null when that can't be read.
export type LiveRequest = { id: string; kind: 'approval' | 'question'; botId: BotId; ownerId: BotId; card: ApprovalItem | QuestionItem | null }

// contact: whom the user talks to about it. at: when it asked, finished or
// failed, and its creation while it is still going. report: null when it is no report.
export type RunRecord = { run: Run; steps: Step[]; contact: BotId | null; at: string; report: Deliverable['report'] }

export type DashboardRecords = {
  bots: Pick<Bot, 'id' | 'name' | 'paused'>[]
  requests: LiveRequest[]
  items: Item[]
  routines: Routine[]
  waiting: RunRecord[]
  open: RunRecord[]
  failed: RunRecord[]
  // Newest first, bounded, like recent.
  finished: RunRecord[]
  recent: PastDecision[]
}

const MAX_ROUTINES = 5
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
const webLink = (link: string | null) => (link && /^https?:\/\//i.test(link) ? link : null)

export function buildDashboard(records: DashboardRecords, now: Date): DashboardData {
  const { bots, items, waiting } = records
  const today = localToday(now)
  const chatOf = ({ run, contact }: RunRecord) => (contact && bots.some((b) => b.id === contact) ? contact : run.employeeId)
  // An item that only announces a waiting task is that task, never a second row.
  const linked = new Map(waiting.flatMap(({ run }) => (run.itemId ? [[run.itemId, items.find((i) => i.id === run.itemId)]] : [])))
  const own = items.filter((i) => !linked.has(i.id))
  return {
    decisions: [
      ...records.requests.map((r) => requestRow(r, now)),
      ...waiting.map((r) => runRow(r, chatOf(r), linked.get(r.run.itemId ?? '')?.due ?? null)),
      ...own.filter((i) => i.status === 'needs_you').map(itemRow),
    ].sort(byUrgency),
    commitments: own.filter((i) => i.status === 'waiting').map((i) => commitment(i, today))
      .sort((a, b) => Number(b.isDue) - Number(a.isDue) || byDate(a.followUp, b.followUp) || compare(a.since, b.since)),
    deliverables: records.finished.map((r) => deliverable(r, chatOf(r))),
    work: workRows([...records.open, ...waiting, ...records.failed], bots, chatOf),
    routines: records.routines.flatMap((r) => (r.enabled && r.nextRunAt && bots.some((b) => b.id === r.botId && !b.paused) ? [{ id: r.id, botId: r.botId, name: r.name, at: r.nextRunAt }] : []))
      .sort((a, b) => compare(a.at, b.at)).slice(0, MAX_ROUTINES),
    recent: records.recent,
  }
}

const byDate = (a: string | null, b: string | null) => compare(a ?? '9999-99-99', b ?? '9999-99-99')
// The earliest date is also the most overdue one.
const byUrgency = (a: Decision, b: Decision) => byDate(a.due, b.due) || compare(a.since, b.since)

function requestRow({ id, kind, botId, ownerId, card }: LiveRequest, now: Date): Decision {
  const more = card?.kind === 'question' ? card.questions.length - 1 : 0
  return {
    key: `card:${id}`, id, botId, chatId: ownerId, due: null, link: null,
    kind: card?.kind === 'approval' && card.plan ? 'plan' : kind,
    title: (card?.kind === 'approval' ? card.action : card?.questions[0]?.question) ?? (kind === 'approval' ? 'Asks for your permission' : 'Asks you a question'),
    detail: card?.kind === 'approval' ? card.detail : more > 0 ? `And ${more} more ${more === 1 ? 'question' : 'questions'}` : null,
    since: card?.at ?? now.toISOString(),
  }
}

function itemRow({ id, botId, title, detail, due, link, createdAt }: Item): Decision {
  return { key: `item:${id}`, kind: 'item', id, botId, chatId: botId, title, detail, due, since: createdAt, link: webLink(link) }
}

function runRow(record: RunRecord, chatId: BotId, due: string | null): Decision {
  const { run, at } = record
  return { key: `run:${run.id}`, id: run.id, botId: run.employeeId, chatId, title: run.brief.goal, due, since: at, link: null, ...whyWaiting(record) }
}

function whyWaiting({ run, steps, report }: RunRecord): Pick<Decision, 'kind' | 'detail'> {
  const [question] = openQuestions(steps)
  if (question !== undefined) {
    // will-bot itself, not a model in a session, put a report on hold: its export can't be used.
    const held = run.brief.report !== null && steps.findLast((s) => s.status === 'done')?.sessionId === null
    return { kind: held ? 'blocked' : 'answers', detail: run.brief.sources.reduce((text, s) => text.replaceAll(s.path, s.name), question) }
  }
  const draft = latestArtifact(steps)
  if (draft && report?.ok === false) return { kind: 'blocked', detail: report.problem }
  const ask = askOf(run, steps)
  // Work that needs an OK to go on can be approved before anything is written.
  return { kind: draft || ask?.final === false ? 'draft' : 'blocked', detail: ask?.question ?? (run.reason && REASON_WORDS[run.reason]) }
}

function commitment(item: Item, today: string): Commitment {
  const { id, botId, title, detail, link, due, checkBackAt } = item
  const followUp = due ?? (checkBackAt && localToday(new Date(checkBackAt)))
  return {
    id, botId, title, detail, link: webLink(link), since: item.waitingSince ?? item.updatedAt,
    followUp, dated: due !== null, isDue: followUp !== null && followUp <= today,
  }
}

function deliverable({ run, steps, at, report }: RunRecord, chatId: BotId): Deliverable {
  return {
    runId: run.id, botId: run.employeeId, chatId, title: run.brief.goal, file: run.deliveredPath?.split(/[\\/]/).at(-1) || run.brief.deliverable,
    finishedAt: at, exceptions: openFailures(run, steps).length > 0, report,
  }
}

function workRows(records: RunRecord[], bots: DashboardRecords['bots'], chatOf: (r: RunRecord) => BotId): Work[] {
  const ids = new Set(records.map((r) => r.run.id))
  const isFailed = (r: RunRecord) => r.run.status === 'failed'
  // Work under way first, then what waits for the user, which is listed as a decision too.
  const rank = (r: RunRecord) => (isFailed(r) ? 2 : r.run.status === 'waiting_human' ? 1 : 0)
  const row = (record: RunRecord): Work => {
    const { run, at } = record
    const parts = records.filter((r) => r.run.parentRunId === run.id).sort((a, b) => compare(a.run.createdAt, b.run.createdAt))
    const helpers = new Set(parts.filter((r) => !isFailed(r)).map((r) => r.run.employeeId))
    return {
      runId: run.id, botId: run.employeeId, chatId: chatOf(record), title: run.brief.goal, status: run.status as Work['status'],
      line: lineOf(record, [...helpers].filter((id) => id !== run.employeeId).map((id) => bots.find((b) => b.id === id)?.name ?? 'a deleted employee')),
      since: at, children: parts.map(row),
    }
  }
  // A part still under way is shown on its own when the task it belongs to is over.
  return records.filter(({ run }) => run.parentRunId === null || (run.status !== 'failed' && !ids.has(run.parentRunId)))
    .sort((a, b) => rank(a) - rank(b) || (isFailed(a) ? compare(b.at, a.at) : compare(a.run.createdAt, b.run.createdAt)))
    .map(row)
}

function lineOf({ run, steps }: RunRecord, helpers: string[]): string {
  switch (run.status) {
    case 'queued': return steps.length ? 'Waiting to go on' : 'Waiting to start'
    case 'waiting_child': return helpers.length ? `Waiting for ${helpers.join(' and ')}` : 'Working on its parts'
    case 'waiting_human': return 'Needs your input'
    case 'failed': {
      const why = REASON_WORDS[run.reason ?? 'fatal_error']
      return `Couldn't finish: ${why[0]!.toLowerCase()}${why.slice(1)}`
    }
    default: {
      const step = steps.findLast((s) => s.status === 'running')
      if (step?.node === 'draft') return `Writing draft ${step.attempt}`
      if (step?.node === 'check' || step?.node === 'review') return 'Checking the draft'
      return 'Working'
    }
  }
}
