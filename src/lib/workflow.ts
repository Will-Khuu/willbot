import { spent, type Artifact, type Evaluation, type Finding, type HelpRequest, type HelpResult, type Reason, type Run, type Step, type Verdict } from './runs'

// What a tracked task does next. Worked out only from its saved steps, with no
// I/O and no model, so a restart picks up exactly where the records end.
//
//   draft -> check -> review -> pass: finish
//     ^                 |
//     +---- revise -----+--- limit reached, stuck or blocked: ask a human
//
// A draft can also end by asking for help: another employee's task runs, and
// the same draft is tried again with what came of it.

// Tries of one step before a technical failure ends the run. Never counts as a draft.
export const MAX_TRIES = 3

export type Failure = { title: string; findings: Finding[] }
export type Revision = { previous: Artifact | null; failures: Failure[]; notes: string[] }

export type Action =
  | { do: 'draft'; attempt: number; revision: Revision | null }
  | { do: 'check'; attempt: number; artifact: Artifact | null }
  | { do: 'review'; attempt: number; artifact: Artifact; problems: string[] }
  | { do: 'delegate'; attempt: number; stepId: string; request: HelpRequest }
  | { do: 'ask'; attempt: number; reason: Reason }
  | { do: 'finish'; status: 'succeeded' | 'failed' | 'cancelled'; reason: Reason }

type Plan = Pick<Run, 'maxAttempts' | 'budgetUsd'> & { brief: Pick<Run['brief'], 'criteria'> }

function artifactOf(steps: readonly Step[], attempt: number): Artifact | null {
  const draft = steps.findLast((s) => s.node === 'draft' && s.attempt === attempt && s.result?.kind === 'draft')
  return draft?.result?.kind === 'draft' ? draft.result.artifact : null
}

// The evaluation that ended an attempt: the review, or the check that stopped it from being reviewed.
function evaluationOf(steps: readonly Step[], attempt: number): Evaluation | null {
  const step = steps.findLast((s) => s.attempt === attempt && s.result?.kind === 'evaluation')
  return step?.result?.kind === 'evaluation' ? step.result.evaluation : null
}

// How the first draft did. It can be a later attempt when an answer was needed first.
export function firstEvaluation(steps: readonly Step[]): Evaluation | null {
  const first = steps.find((s) => s.status === 'done' && s.result?.kind === 'evaluation')
  return first ? evaluationOf(steps, first.attempt) : null
}

// What the user added before anything was drafted.
export function notesBeforeDraft(steps: readonly Step[]): string[] {
  return humanNotes(beforeDraft(steps))
}

export function beforeDraft(steps: readonly Step[]): readonly Step[] {
  const drafted = steps.findIndex((s) => s.result?.kind === 'draft')
  return drafted < 0 ? steps : steps.slice(0, drafted)
}

const failing = (e: Evaluation): Verdict[] => e.verdicts.filter((v) => !v.pass)

// True when nothing that failed before got better: every old failure is still
// there, scored no higher and with no fewer problems.
export function isStuck(before: Evaluation, after: Evaluation): boolean {
  const old = failing(before)
  if (old.length === 0) return false
  const now = new Map(failing(after).map((v) => [v.id, v]))
  return old.every((v) => {
    const still = now.get(v.id)
    return still !== undefined && still.score <= v.score && still.findings.length >= v.findings.length
  })
}

function humanNotes(steps: readonly Step[]): string[] {
  return steps.flatMap((s) => (s.result?.kind === 'human' && s.result.note ? [s.result.note] : []))
}

function draftAgain(steps: readonly Step[], last: number): Action {
  const evaluation = evaluationOf(steps, last)
  return {
    do: 'draft',
    attempt: last + 1,
    revision: {
      previous: artifactOf(steps, last),
      failures: evaluation ? failing(evaluation).map(({ title, findings }) => ({ title, findings })) : [],
      notes: humanNotes(steps),
    },
  }
}

// Going back to a draft that stopped to ask for help uses up no attempt.
function draftSame(steps: readonly Step[], attempt: number): Action {
  return attempt === 1 ? { do: 'draft', attempt, revision: null } : draftAgain(steps, attempt - 1)
}

export function nextAction(run: Plan, all: readonly Step[]): Action {
  const steps = all.filter((s) => s.status === 'done')
  const last = steps.at(-1)

  // Tries that broke since the last step that finished.
  const broken = all.slice(last ? all.lastIndexOf(last) + 1 : 0).filter((s) => s.status === 'error' || s.status === 'interrupted')
  if (broken.length >= MAX_TRIES) return { do: 'finish', status: 'failed', reason: 'fatal_error' }

  const asked = steps.filter((s) => s.result?.kind === 'human' && s.result.decision === 'revise').length
  const attempt = last?.attempt ?? 1
  // Money is checked before every step a model runs, and the user can add more by asking for a revision.
  const overBudget = spent(all) >= run.budgetUsd * (1 + asked)
  const paid = (action: Action): Action => (overBudget ? { do: 'ask', attempt, reason: 'budget' } : action)

  if (!last?.result) return paid({ do: 'draft', attempt: 1, revision: null })
  const { result } = last

  switch (result.kind) {
    case 'help':
      return paid({ do: 'delegate', attempt, stepId: last.id, request: result.request })
    case 'child':
      return paid(draftSame(steps, attempt))
    case 'missing':
      return { do: 'ask', attempt, reason: 'missing_information' }
    case 'draft': {
      const before = artifactOf(steps, attempt - 1)
      // A person's note may need no change to the file, so only the reviewer's loop stops here.
      const unchanged = before !== null && result.artifact?.sha256 === before.sha256
      const byHuman = steps.slice(0, -1).findLast((s) => s.result?.kind !== 'help' && s.result?.kind !== 'child')?.node === 'human'
      if (unchanged && !byHuman) return { do: 'ask', attempt, reason: 'no_improvement' }
      return { do: 'check', attempt, artifact: result.artifact }
    }
    case 'invalid_review': {
      const artifact = artifactOf(steps, attempt)
      const invalid = steps.filter((s) => s.attempt === attempt && s.result?.kind === 'invalid_review').length
      if (invalid >= 2 || !artifact) return { do: 'ask', attempt, reason: 'invalid_review' }
      return paid({ do: 'review', attempt, artifact, problems: result.problems })
    }
    case 'evaluation': {
      const artifact = artifactOf(steps, attempt)
      if (result.evaluation.pass && artifact) {
        const reviewed = last.node === 'review' || run.brief.criteria.length === 0
        return reviewed
          ? { do: 'finish', status: 'succeeded', reason: 'passed' }
          : paid({ do: 'review', attempt, artifact, problems: [] })
      }
      const sinceHuman = attempt - (steps.findLast((s) => s.node === 'human')?.attempt ?? 0)
      if (sinceHuman >= run.maxAttempts) return { do: 'ask', attempt, reason: 'max_attempts' }
      const before = sinceHuman > 1 ? evaluationOf(steps, attempt - 1) : null
      if (before && isStuck(before, result.evaluation)) return { do: 'ask', attempt, reason: 'no_improvement' }
      return paid(draftAgain(steps, attempt))
    }
    case 'human':
      if (result.decision === 'cancel') return { do: 'finish', status: 'cancelled', reason: 'cancelled' }
      if (result.decision === 'accept') return { do: 'finish', status: 'succeeded', reason: 'accepted' }
      return paid(draftAgain(steps, attempt))
  }
}

// The last draft that left a file, which is what the user gets or decides on.
export function latestArtifact(steps: readonly Step[]): Artifact | null {
  const step = steps.findLast((s) => s.status === 'done' && s.result?.kind === 'draft' && s.result.artifact)
  return step?.result?.kind === 'draft' ? step.result.artifact : null
}

export function latestEvaluation(steps: readonly Step[]): Evaluation | null {
  const step = steps.findLast((s) => s.status === 'done' && s.result?.kind === 'evaluation')
  return step?.result?.kind === 'evaluation' ? step.result.evaluation : null
}

export function openQuestions(steps: readonly Step[]): string[] {
  const last = steps.findLast((s) => s.status === 'done')
  return last?.result?.kind === 'missing' ? last.result.questions : []
}

export function helpOf(steps: readonly Step[]): HelpResult[] {
  return steps.flatMap((s) => (s.result?.kind === 'child' ? [s.result.help] : []))
}

// The sources, plus the files other employees made for this task. Each was
// reviewed on its own, so it counts as a source.
export function withHelp<T extends Pick<Run, 'brief'>>(run: T, help: readonly HelpResult[]): T {
  const sources = [...run.brief.sources]
  for (const { status, artifact } of help) {
    if (status !== 'succeeded' || !artifact) continue
    let name = artifact.name
    for (let n = 2; sources.some((s) => s.name.toLowerCase() === name.toLowerCase()); n++) name = `${n}-${artifact.name}`
    sources.push({ ...artifact, name })
  }
  return { ...run, brief: { ...run.brief, sources } }
}

// How often one task may ask other employees for something.
export const MAX_HELP = 2

// Why an employee may not be given a task. chain is everyone already working on
// it, from whoever first assigned it down to whoever is assigning now.
export const MAX_DEPTH = 3
export function refuseDelegation(chain: readonly string[], target: string): string | null {
  if (chain.at(-1) === target) return "An employee can't assign a task to itself."
  if (chain.includes(target)) return 'That employee is already waiting on this task, so it would go in a circle.'
  if (chain.length > MAX_DEPTH) return `A task can be passed on at most ${MAX_DEPTH} times.`
  return null
}
