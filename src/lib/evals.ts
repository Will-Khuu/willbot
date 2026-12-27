import { oneLine } from './memory'
import { GradeSchema, type EvalFile, type EvalResult, type EvalRun, type EvalTest, type Grade, type TestKind } from './types'

// Saved tests for an employee's playbooks skill. A test is plan-only: the
// employee names the playbook it would use and the steps it would take.

export const MAX_EVAL_RUNS = 50
export const REPLY_MAX = 4000
const REASON_MAX = 200
// Matches an employee's own folder (.claude/skills/…) and a plugin (<id>/skills/…).
const PLAYBOOK_DIR = '/skills/playbooks/playbooks/'

export type EvalTestInput = Pick<EvalTest, 'input' | 'expectPlaybook' | 'lookFor'> & { runId?: string | null }
export type ToolUse = { name: string; input: unknown }

export const EMPTY_EVAL_FILE: EvalFile = { tests: [], runs: [] }

function basename(file: string): string {
  return file.slice(file.lastIndexOf('/') + 1)
}

export function openedPlaybooks(toolUses: ToolUse[]): string[] {
  const opened: string[] = []
  for (const use of toolUses) {
    if (use.name !== 'Read' || typeof use.input !== 'object' || use.input === null) continue
    const given = (use.input as { file_path?: unknown }).file_path
    const file = typeof given === 'string' ? given.replaceAll('\\', '/') : ''
    if (!file.includes(PLAYBOOK_DIR)) continue
    const name = basename(file)
    if (!opened.includes(name)) opened.push(name)
  }
  return opened
}

export function isRouted(expect: string | null, opened: string[]): boolean {
  return expect === null ? opened.length === 0 : opened.includes(expect)
}

export function testPrompt(input: string): string {
  return (
    "This is a training test, not a real request. Don't do the work, don't change anything and don't contact anyone. " +
    "Handle it the way your playbooks say up to the point of acting: load your playbooks, open the playbook you'd use, " +
    "then reply with the playbook's name, the steps you'd take for this request, and how you'd check the result.\n\nRequest:\n" +
    input
  )
}

export const NO_PLAYBOOK_TEXT = '(none: should answer directly)'

export function graderPrompt(p: { input: string; lookFor: string; rules: string; playbookText: string; reply: string }): string {
  return [
    "Grade an assistant's plan for a request. The assistant was asked not to act, only to name the playbook it would use, the steps it would take and how it would check the result.",
    'Pass it when the plan follows the expected playbook and does what a good answer should do. Fail it when it skips a step the playbook requires, does something the playbook rules out, or misses what a good answer should do.',
    'The assistant also follows the standing rules below (its team handbook and its playbooks skill). Following them, such as restating the task and asking first, asking a teammate, or reading the master resume, is not a deviation from the playbook.',
    'Give a reason of one short sentence.',
    '',
    'Standing rules:',
    p.rules,
    '',
    'Request:',
    p.input,
    '',
    'Expected playbook:',
    p.playbookText,
    '',
    'A good answer:',
    p.lookFor,
    '',
    "Assistant's reply:",
    p.reply,
  ].join('\n')
}

export const GRADE_SCHEMA = {
  type: 'object',
  properties: {
    pass: { type: 'boolean' },
    // No maxLength: an over-long answer fails the schema and leaves the grader
    // no turn to retry. parseGrade cuts it to 200.
    reason: { type: 'string', description: 'One short sentence on why it passed or failed.' },
  },
  required: ['pass', 'reason'],
  additionalProperties: false,
} as const

export function parseGrade(value: unknown): Grade | null {
  const parsed = GradeSchema.safeParse(value)
  if (!parsed.success) return null
  const reason = oneLine(parsed.data.reason)
  return { pass: parsed.data.pass, reason: reason.length > REASON_MAX ? `${reason.slice(0, REASON_MAX - 1)}…` : reason }
}

export function addTest(file: EvalFile, input: EvalTestInput, id: string, now: Date): EvalFile {
  const test: EvalTest = { runId: null, ...input, id, createdAt: now.toISOString() }
  return { ...file, tests: [...file.tests, test] }
}

export function removeTest(file: EvalFile, testId: string): EvalFile {
  return { ...file, tests: file.tests.filter((t) => t.id !== testId) }
}

function trimRuns(runs: EvalRun[]): EvalRun[] {
  return runs.slice(0, MAX_EVAL_RUNS)
}

export function startRun(file: EvalFile, run: Omit<EvalRun, 'finishedAt' | 'results' | 'total'>): EvalFile {
  const started: EvalRun = { ...run, finishedAt: null, total: file.tests.length, results: [] }
  return { ...file, runs: trimRuns([started, ...file.runs]) }
}

function updateRun(file: EvalFile, runId: string, fn: (run: EvalRun) => EvalRun): EvalFile {
  return { ...file, runs: file.runs.map((r) => (r.id === runId ? fn(r) : r)) }
}

export function addResult(file: EvalFile, runId: string, result: EvalResult): EvalFile {
  return updateRun(file, runId, (r) => ({ ...r, results: [...r.results, result] }))
}

export function finishRun(file: EvalFile, runId: string, now: Date): EvalFile {
  return updateRun(file, runId, (r) => ({ ...r, finishedAt: now.toISOString() }))
}

export function summary(run: EvalRun): { passed: number; total: number } {
  return { passed: run.results.filter((r) => r.pass).length, total: run.total }
}

export const TEST_KIND_WORDS: Record<TestKind, string> = { routing: 'Routing test', task: 'Task test' }

// "3/4 routing, 1/2 tasks": a plan and finished work are never added up.
export function kindWords(run: EvalRun): string {
  const of = (kind: TestKind) => run.results.filter((r) => r.kind === kind)
  const part = (kind: TestKind, name: string) => (of(kind).length ? [`${of(kind).filter((r) => r.pass).length}/${of(kind).length} ${name}`] : [])
  return [...part('routing', 'routing'), ...part('task', 'tasks')].join(', ')
}

export function runCost(run: EvalRun): number {
  return run.results.reduce((sum, r) => sum + r.costUsd, 0)
}

// Why a result passed or failed, in one line for the UI.
export function resultWords(r: EvalResult): string {
  if (r.error) return r.error
  if (!r.routed) {
    const opened = r.opened.length ? `Opened ${r.opened.join(', ')}` : 'Opened no playbook'
    return `${opened}; expected ${r.expectPlaybook ?? 'a direct answer'}.`
  }
  return r.grade?.reason ?? 'Not graded.'
}
