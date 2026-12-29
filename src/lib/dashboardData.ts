import { buildDashboard, type DashboardData, type LiveRequest, type RunRecord } from './dashboard'
import { contactFor } from './engine'
import { reportPreview } from './reports'
import type { Run } from './runs'
import { failedRuns, finishedRuns, openRuns, stepsOf, userDecisions, waitingRuns } from './runStore'
import { pendingDecisions } from './runtime'
import { listBots, readChat, readItems, readRoutines } from './store'
import type { ChatItem } from './types'
import { latestArtifact } from './workflow'

const DAY_MS = 86_400_000
const MAX_DELIVERABLES = 20
const MAX_FAILED = 50
const MAX_RECENT = 5

// Throws when a store can't be read, so that is never shown as nothing to do.
export function readDashboard(now = new Date()): DashboardData {
  const ago = (days: number) => new Date(+now - days * DAY_MS).toISOString()
  return buildDashboard({
    bots: listBots(),
    requests: pendingDecisions().map(withCard),
    items: readItems(),
    routines: readRoutines(),
    waiting: waitingRuns().map(({ run, at }) => recordOf(run, at)),
    open: openRuns().map((run) => recordOf(run, run.createdAt)),
    failed: failedRuns(ago(1), MAX_FAILED).map(({ run, at }) => recordOf(run, at)),
    finished: finishedRuns(MAX_DELIVERABLES).map(({ run, at }) => recordOf(run, at)),
    recent: userDecisions(ago(7), MAX_RECENT).map(({ run, decision, at }) => ({ runId: run.id, botId: run.employeeId, title: run.brief.goal, decision, at })),
  }, now)
}

function recordOf(run: Run, at: string): RunRecord {
  const steps = stepsOf(run.id)
  const shown = run.status === 'succeeded' || run.status === 'waiting_human'
  return { run, steps, at, contact: contactFor(run), report: shown ? reportPreview(run, latestArtifact(steps)) : null }
}

function withCard(request: Omit<LiveRequest, 'card'>): LiveRequest {
  let card: ChatItem | undefined
  try {
    card = readChat(request.ownerId).items.find((i) => i.id === request.id)
  } catch (e) {
    // The request is still live, so it is shown without its words.
    console.error(`will-bot: could not read the chat of ${request.ownerId}`, e)
  }
  return { ...request, card: card?.kind === 'approval' || card?.kind === 'question' ? card : null }
}
