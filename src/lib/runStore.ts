import fs from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { currentStamp } from './clientWorkspace'
import { dataPath } from './dataDir'
import { SuggestionSchema, type Suggestion } from './improve'
import { NO_TOKENS, RunSchema, StepSchema, type HumanDecision, type Run, type RunAsk, type RunEvent, type RunTrace, type Step } from './runs'
import type { BotId } from './types'
import { latestArtifact, recoverBrief, recoverHelp } from './workflow'

// Tracked tasks on disk. A step and the run it moves on are saved together, so
// a crash leaves the records either before a change or after it, never between.

const SCHEMA = `
  CREATE TABLE runs (
    id TEXT PRIMARY KEY, employee_id TEXT NOT NULL, requester_id TEXT, reviewer_id TEXT,
    status TEXT NOT NULL, created_at TEXT NOT NULL, data TEXT NOT NULL
  );
  CREATE INDEX runs_status ON runs (status);
  CREATE TABLE steps (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL,
    run_id TEXT NOT NULL REFERENCES runs (id) ON DELETE CASCADE, data TEXT NOT NULL
  );
  CREATE INDEX steps_run ON steps (run_id);
  CREATE TABLE events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
    step_id TEXT, at TEXT NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL
  );
  CREATE INDEX events_run ON events (run_id);
  PRAGMA user_version = 1;
`

const SUGGESTIONS = `
  CREATE TABLE suggestions (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, employee_id TEXT NOT NULL, data TEXT NOT NULL);
  PRAGMA user_version = 2;
`

// Next dev re-evaluates modules on HMR; one connection survives it.
const g = globalThis as typeof globalThis & { __willbotRuns?: DatabaseSync }

function db(): DatabaseSync {
  if (g.__willbotRuns) return g.__willbotRuns
  const file = dataPath('runs.db')
  fs.mkdirSync(dataPath(), { recursive: true, mode: 0o700 })
  // Briefs and drafts are private. SQLite gives its side files the same mode.
  fs.closeSync(fs.openSync(file, 'a', 0o600))
  const open = new DatabaseSync(file)
  try {
    open.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;')
    const version = Number(open.prepare('PRAGMA user_version').get()?.user_version)
    if (version === 0) open.exec(`BEGIN IMMEDIATE; ${SCHEMA} COMMIT;`)
    if (version < 2) open.exec(`BEGIN IMMEDIATE; ${SUGGESTIONS} COMMIT;`)
  } catch (e) {
    // Left open, Windows would not let anyone replace the file that can't be read.
    open.close()
    throw e
  }
  g.__willbotRuns = open
  recoverOutcomes(open)
  recoverAsks(open)
  return open
}

// Tasks from before will-bot kept what an accepted file had failed don't say it.
// It is worked out once from the records and saved, oldest first, because what one
// task was given depends on how the ones before it ended. A field that is there is
// never touched, so opening the database again changes nothing.
function recoverOutcomes(open: DatabaseSync): void {
  const briefs = open.prepare("SELECT id, created_at AS at FROM runs WHERE json_type(data, '$.brief.background') IS NULL").all() as { id: string; at: string }[]
  const results = open.prepare("SELECT id, json_extract(data, '$.endedAt') AS at FROM steps WHERE json_extract(data, '$.result.kind') = 'child' AND json_type(data, '$.result.help.failed') IS NULL")
    .all() as { id: string; at: string }[]
  if (briefs.length + results.length === 0) return
  const todo = [...results.map((r) => ({ ...r, fix: recoverStep })), ...briefs.map((r) => ({ ...r, fix: recoverRun }))].sort((a, b) => a.at.localeCompare(b.at))
  together(() => {
    for (const { id, fix } of todo) {
      try {
        fix(open, id)
      } catch (e) {
        // Left as it is, it counts as not known.
        console.error('will-bot: could not read an old task record', id, e)
      }
    }
  })
}

// Tasks that already waited for the user when will-bot was updated have no ask yet.
// The phone was told about them through their old item, so not again.
function recoverAsks(open: DatabaseSync): void {
  const rows = open.prepare("SELECT id FROM runs WHERE status = 'waiting_human' AND json_type(data, '$.ask') IS NOT 'object'").all() as { id: string }[]
  if (rows.length === 0) return
  together(() => {
    for (const { id } of rows) {
      try {
        const asked = open.prepare("SELECT max(at) AS at FROM events WHERE run_id = ? AND type = 'asked'").get(id) as { at: string | null }
        const run = savedRun(id)
        // Another process may have opened the records at the same moment.
        if (run?.status !== 'waiting_human' || run.ask) continue
        putRun({ ...run, ask: newAsk(stepsOf(id), { at: asked.at ?? run.updatedAt, notice: null }) })
      } catch (e) {
        console.error('will-bot: could not read an old task record', id, e)
      }
    }
  })
}

export const newAsk = (steps: readonly Step[], over: Partial<RunAsk> = {}): RunAsk =>
  ({ id: randomUUID(), at: new Date().toISOString(), draft: latestArtifact(steps)?.sha256 ?? null, notice: 'pending', ...over })

function recoverStep(open: DatabaseSync, id: string): void {
  const step = parseStep(open.prepare('SELECT data FROM steps WHERE id = ?').get(id))
  if (step.result?.kind !== 'child') return
  const { help } = step.result
  const next: Step = { ...step, result: { kind: 'child', help: recoverHelp(help, help.runId ? getRun(help.runId) : null, help.runId ? stepsOf(help.runId) : []) } }
  open.prepare('UPDATE steps SET data = ? WHERE id = ?').run(JSON.stringify(next), id)
}

function recoverRun(open: DatabaseSync, id: string): void {
  const run = savedRun(id)!
  const parent = run.parentRunId ? savedRun(run.parentRunId) : null
  const before = parent ? stepsOf(parent.id).filter((s) => s.endedAt !== null && s.endedAt <= run.createdAt) : []
  open.prepare('UPDATE runs SET data = ? WHERE id = ?').run(JSON.stringify({ ...run, brief: recoverBrief(run.brief, parent, before) }), id)
}

export function closeRunStore(): void {
  g.__willbotRuns?.close()
  g.__willbotRuns = undefined
}

function together<T>(change: () => T): T {
  const d = db()
  d.exec('BEGIN IMMEDIATE')
  try {
    const out = change()
    d.exec('COMMIT')
    return out
  } catch (e) {
    d.exec('ROLLBACK')
    throw e
  }
}

type Row = { data: string }
const parseSaved = (row: unknown): Run => RunSchema.parse(JSON.parse((row as Row).data))
// A task from another client's workspace is only ever seen as this. What it says
// stays on disk, and no list, tool, review or dashboard can show it.
const isForeign = (run: Run) => run.brief.workspace !== currentStamp()
const parseRun = (row: unknown): Run => {
  const run = parseSaved(row)
  if (!isForeign(run)) return run
  return { ...run, workflow: null, deliveredPath: null, brief: { ...run.brief, goal: 'A task from another client workspace', details: '', deliverable: 'hidden.md', playbook: null, sources: [], background: [], rules: { sections: [], limits: [] }, reviewGuide: '', criteria: [], notes: null, report: null } }
}
const parseStep = (row: unknown): Step => StepSchema.parse(JSON.parse((row as Row).data))

function putRun(run: Run): void {
  db().prepare(`
    INSERT INTO runs (id, employee_id, requester_id, reviewer_id, status, created_at, data) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET status = excluded.status, data = excluded.data
  `).run(run.id, run.employeeId, run.requesterId, run.reviewerId, run.status, run.createdAt, JSON.stringify(run))
}

export type NewEvent = { stepId?: string; type: string; data?: Record<string, unknown> }

function putEvents(runId: string, events: readonly NewEvent[]): void {
  const insert = db().prepare('INSERT INTO events (run_id, step_id, at, type, data) VALUES (?, ?, ?, ?, ?)')
  for (const e of events) insert.run(runId, e.stepId ?? null, new Date().toISOString(), e.type, JSON.stringify(e.data ?? {}))
}

export function insertRun(run: Run): void {
  together(() => {
    putRun(run)
    putEvents(run.id, [{ type: 'created', data: { employee: run.employeeId, requester: run.requesterId, reviewer: run.reviewerId } }])
  })
}

function savedRun(id: string): Run | null {
  const row = db().prepare('SELECT data FROM runs WHERE id = ?').get(id)
  return row ? parseSaved(row) : null
}

export function getRun(id: string): Run | null {
  const row = db().prepare('SELECT data FROM runs WHERE id = ?').get(id)
  return row ? parseRun(row) : null
}

export function stepsOf(runId: string): Step[] {
  const run = savedRun(runId)
  if (run && isForeign(run)) return []
  return db().prepare('SELECT data FROM steps WHERE run_id = ? ORDER BY seq').all(runId).map(parseStep)
}

export function traceOf(id: string): RunTrace | null {
  const run = getRun(id)
  if (!run) return null
  const events = db().prepare('SELECT * FROM events WHERE run_id = ? ORDER BY id').all(id) as
    { id: number; run_id: string; step_id: string | null; at: string; type: string; data: string }[]
  return {
    run,
    steps: stepsOf(id),
    events: (run.brief.workspace === currentStamp() ? events : []).map((e): RunEvent => ({ id: e.id, runId: e.run_id, stepId: e.step_id, at: e.at, type: e.type, data: JSON.parse(e.data) })),
    children: childrenOf(id).flatMap((c) => traceOf(c.id) ?? []),
  }
}

// The task a step asked another employee for.
export function childOf(stepId: string): Run | null {
  const row = db().prepare("SELECT data FROM runs WHERE json_extract(data, '$.parentStepId') = ?").get(stepId)
  return row ? parseRun(row) : null
}

export function childrenOf(runId: string): Run[] {
  return db().prepare("SELECT data FROM runs WHERE json_extract(data, '$.parentRunId') = ? ORDER BY created_at, rowid").all(runId).map(parseRun)
}

// What an employee gave to others since a moment, newest first.
export function askedFor(botId: BotId, since: string): Run[] {
  return db().prepare('SELECT data FROM runs WHERE requester_id = ? AND created_at >= ? ORDER BY created_at DESC').all(botId, since).map(parseRun)
}

// Runs still to be worked on, oldest first.
export function openRuns(): Run[] {
  return db().prepare("SELECT data FROM runs WHERE status IN ('queued', 'running', 'waiting_child') ORDER BY created_at").all().map(parseRun)
}

// Finished or waiting runs whose requester hasn't been told.
export function unreportedRuns(): Run[] {
  return db().prepare("SELECT data FROM runs WHERE status NOT IN ('queued', 'running', 'waiting_child') AND json_extract(data, '$.reported') IS NOT status")
    .all().map(parseRun)
}

// A run with the time of the event that left it as it is. updatedAt can't say
// that, because telling the requester changes it too.
export type TimedRun = { run: Run; at: string }
const timed = (types: string) => `SELECT data, coalesce((SELECT max(at) FROM events WHERE run_id = runs.id AND type IN (${types})), json_extract(data, '$.updatedAt')) AS at FROM runs`
const parseTimed = (row: unknown): TimedRun => ({ run: parseRun(row), at: (row as { at: string }).at })

// Every run that waits for the user, with when it asked.
export function waitingRuns(): TimedRun[] {
  return db().prepare(`${timed("'asked'")} WHERE status = 'waiting_human' ORDER BY created_at`).all().map(parseTimed)
}

// The user's own finished tasks, not the parts of them or those they cleared. Last finished first.
export function finishedRuns(limit: number): TimedRun[] {
  return db().prepare(`${timed("'finished'")} WHERE status = 'succeeded' AND json_extract(data, '$.parentRunId') IS NULL AND json_extract(data, '$.clearedAt') IS NULL ORDER BY at DESC LIMIT ?`).all(limit).map(parseTimed)
}

export function failedRuns(since: string, limit: number): TimedRun[] {
  return db().prepare(`SELECT * FROM (${timed("'finished', 'error'")} WHERE status = 'failed') WHERE at >= ? ORDER BY at DESC LIMIT ?`).all(since, limit).map(parseTimed)
}

// What the user decided about tasks, newest first. An answer to an employee's
// question is saved as revise too. Cancelling leaves no step, so it isn't here.
export function userDecisions(since: string, limit: number): { run: Run; decision: 'accept' | 'revise' | 'answer'; at: string }[] {
  const rows = db().prepare(`
    SELECT runs.data AS data, json_extract(steps.data, '$.result.decision') AS decision, json_extract(steps.data, '$.endedAt') AS at,
      (SELECT json_extract(p.data, '$.result.kind') FROM steps p WHERE p.run_id = steps.run_id AND p.seq < steps.seq AND json_extract(p.data, '$.status') = 'done' ORDER BY p.seq DESC LIMIT 1) AS after
    FROM steps JOIN runs ON runs.id = steps.run_id
    WHERE json_extract(steps.data, '$.result.kind') = 'human' AND json_extract(steps.data, '$.result.by') = 'user' AND at >= ?
    ORDER BY steps.seq DESC LIMIT ?
  `).all(since, limit) as { data: string; decision: 'accept' | 'revise'; at: string; after: string | null }[]
  return rows.map((r) => ({ run: parseRun(r), decision: r.decision === 'revise' && r.after === 'missing' ? 'answer' : r.decision, at: r.at }))
}

// Runs an employee asked for, did or reviewed, newest first.
export function runsOf(botId: BotId, limit = 30): Run[] {
  return db().prepare('SELECT data FROM runs WHERE employee_id = ?1 OR requester_id = ?1 OR reviewer_id = ?1 ORDER BY created_at DESC LIMIT ?2')
    .all(botId, limit).map(parseRun)
}

export type RunPatch = Partial<Pick<Run, 'status' | 'reason' | 'deliveredPath' | 'reported' | 'ask' | 'itemId' | 'clearedAt'>>

function patchRun(id: string, patch: RunPatch): Run {
  const run = savedRun(id)
  if (!run) throw new Error('That task was deleted.')
  const next = { ...run, ...patch, updatedAt: new Date().toISOString() }
  // Whatever moves a task on also ends what it asked.
  if (next.status !== 'waiting_human') next.ask = null
  putRun(next)
  return getRun(id)!
}

export function updateRun(id: string, patch: RunPatch, ...events: NewEvent[]): Run {
  return together(() => {
    const next = patchRun(id, patch)
    putEvents(id, events)
    return next
  })
}

export function startStep(step: Omit<Step, 'id' | 'startedAt'>, ...events: NewEvent[]): Step {
  return together(() => {
    const started: Step = { ...step, id: randomUUID(), startedAt: new Date().toISOString() }
    db().prepare('INSERT INTO steps (id, run_id, data) VALUES (?, ?, ?)').run(started.id, started.runId, JSON.stringify(started))
    patchRun(step.runId, { status: 'running', reason: null })
    putEvents(step.runId, [{ stepId: started.id, type: 'step_started', data: { node: step.node, attempt: step.attempt } }, ...events])
    return started
  })
}

export type StepEnd = Pick<Step, 'status'> & Partial<Pick<Step, 'result' | 'error' | 'sessionId' | 'model' | 'costUsd' | 'tokens' | 'context'>>

// Only a step still running can end, so a late answer from a cancelled or
// interrupted step changes nothing.
export function endStep(id: string, end: StepEnd): Step | null {
  return together(() => {
    const row = db().prepare('SELECT data FROM steps WHERE id = ?').get(id)
    const step = row ? parseStep(row) : null
    if (step?.status !== 'running') return null
    const ended: Step = { ...step, ...end, endedAt: new Date().toISOString() }
    db().prepare('UPDATE steps SET data = ? WHERE id = ?').run(JSON.stringify(ended), id)
    putEvents(step.runId, [{ stepId: id, type: 'step_ended', data: { node: step.node, attempt: step.attempt, status: end.status, error: end.error ?? null } }])
    return ended
  })
}

export type NewDecision = { decision: HumanDecision; note: string; by: 'user' | 'employee'; nodeId: string | null; attempt: number }

// Takes one answer to what a task asked: the answer, who gave it, when, and what
// the task does next are saved together. Null when that question isn't open any more.
export function saveDecision(runId: string, askId: string, { decision, note, by, nodeId, attempt }: NewDecision): Run | null {
  return together(() => {
    const run = getRun(runId)
    if (run?.status !== 'waiting_human' || run.ask?.id !== askId) return null
    const decided = { ask: askId, draft: run.ask.draft, decision, note, by }
    if (decision === 'cancel') {
      // The user did this, so nobody needs telling.
      const next = patchRun(runId, { status: 'cancelled', reason: 'cancelled', reported: 'cancelled' })
      putEvents(runId, [{ type: 'decided', data: decided }, { type: 'finished', data: { status: 'cancelled' } }])
      return next
    }
    const at = new Date().toISOString()
    const step: Step = {
      id: randomUUID(), runId, node: 'human', nodeId, attempt, status: 'done', employeeId: null, model: null, context: [], result: { kind: 'human', decision, note, by },
      error: null, sessionId: null, costUsd: 0, tokens: NO_TOKENS, startedAt: at, endedAt: at,
    }
    db().prepare('INSERT INTO steps (id, run_id, data) VALUES (?, ?, ?)').run(step.id, runId, JSON.stringify(step))
    putEvents(runId, [{ stepId: step.id, type: 'decided', data: decided }])
    // The task goes on, so its next outcome is news even if it is the same one.
    return patchRun(runId, { status: 'queued', reason: null, reported: null })
  })
}

// The phone was told about this question. False when it was answered meanwhile.
export function noticeSent(runId: string, askId: string): boolean {
  return together(() => {
    const run = getRun(runId)
    if (run?.ask?.id !== askId) return false
    patchRun(runId, { ask: { ...run.ask, notice: 'sent' } })
    return true
  })
}

// Tasks whose old tracked item is not closed yet.
export function linkedRuns(): Run[] {
  return db().prepare("SELECT data FROM runs WHERE json_extract(data, '$.itemId') IS NOT NULL").all().map(parseRun)
}

export function linkedItemIds(): Set<string> {
  return new Set(db().prepare("SELECT json_extract(data, '$.itemId') AS id FROM runs WHERE json_extract(data, '$.itemId') IS NOT NULL").all().map((r) => String(r.id)))
}

export function addEvent(runId: string, event: NewEvent): void {
  putEvents(runId, [event])
}

// Other employees' tasks that this one made a part of, or that made a part of its tasks.
export function tasksTiedTo(botId: BotId): Run[] {
  return db().prepare(`
    WITH own AS (SELECT id, json_extract(data, '$.parentRunId') AS parent FROM runs WHERE employee_id = ?1)
    SELECT data FROM runs WHERE employee_id <> ?1
      AND (id IN (SELECT parent FROM own WHERE parent IS NOT NULL) OR json_extract(data, '$.parentRunId') IN (SELECT id FROM own))
    ORDER BY created_at
  `).all(botId).map(parseRun)
}

// Only the tasks it worked on. What it asked for or reviewed is someone else's work.
export function deleteRuns(botId: BotId): void {
  together(() => {
    db().prepare('DELETE FROM runs WHERE employee_id = ?').run(botId)
    db().prepare('DELETE FROM suggestions WHERE employee_id = ?').run(botId)
  })
}

const parseSuggestion = (row: unknown): Suggestion => SuggestionSchema.parse(JSON.parse((row as Row).data))

// Not drawn from another client's tasks.
const isOwn = (s: Suggestion) => [...s.evidence, ...s.heldOut.map((h) => h.runId)].every((id) => (savedRun(id)?.brief.workspace ?? currentStamp()) === currentStamp())

// Newest first.
export function suggestionsOf(botId: BotId): Suggestion[] {
  return db().prepare('SELECT data FROM suggestions WHERE employee_id = ? ORDER BY seq DESC').all(botId).map(parseSuggestion).filter(isOwn)
}

export function getSuggestion(id: string): Suggestion | null {
  const row = db().prepare('SELECT data FROM suggestions WHERE id = ?').get(id)
  return row ? parseSuggestion(row) : null
}

export function insertSuggestion(s: Suggestion): void {
  db().prepare('INSERT INTO suggestions (id, employee_id, data) VALUES (?, ?, ?)').run(s.id, s.employeeId, JSON.stringify(s))
}

// Being written or tested, oldest first.
export function openSuggestions(): Suggestion[] {
  return db().prepare("SELECT data FROM suggestions WHERE json_extract(data, '$.status') IN ('writing', 'testing') ORDER BY seq").all().map(parseSuggestion).filter(isOwn)
}

// Null when it was deleted meanwhile.
export function updateSuggestion(id: string, change: (s: Suggestion) => Partial<Suggestion>): Suggestion | null {
  return together(() => {
    const s = getSuggestion(id)
    if (!s) return null
    const next = { ...s, ...change(s) }
    db().prepare('UPDATE suggestions SET data = ? WHERE id = ?').run(JSON.stringify(next), id)
    return next
  })
}
