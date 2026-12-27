import { arrowsOf, workflowOf, type Arrow, type GraphNode, type When, type Workflow } from './graph'
import { REASON_WORDS, spent, type Artifact, type Evaluation, type Failure, type HelpRequest, type HelpResult, type Reason, type Run, type Step, type Verdict } from './runs'

// What a tracked task does next. Its saved steps are replayed through its
// workflow, with no I/O and no model, so a restart picks up exactly where the
// records end.
//
// A draft can also end by asking for help: another employee's task runs, and
// the same draft is tried again with what came of it.

export type Revision = { previous: Artifact | null; failures: Failure[]; notes: string[] }

type TaskNode = Extract<GraphNode, { type: 'task' }>
export type Action =
  | { do: 'draft'; nodeId: string; attempt: number; revision: Revision | null }
  | { do: 'check'; nodeId: string; attempt: number; artifact: Artifact | null }
  | { do: 'combine'; nodeId: string; attempt: number; parts: string[] }
  | { do: 'review'; nodeId: string; attempt: number; artifact: Artifact; problems: string[] }
  | { do: 'delegate'; attempt: number; stepId: string; request: HelpRequest }
  // key names this start of the task, so a restart finds it again.
  | { do: 'task'; nodeId: string; attempt: number; node: TaskNode; key: string; refused: string | null }
  | { do: 'ask'; nodeId: string; attempt: number; reason: Reason; question: string | null }
  | { do: 'finish'; status: 'succeeded' | 'failed' | 'cancelled'; reason: Reason }

type Route = Pick<Run, 'maxAttempts'> & { workflow?: Workflow | null; brief: Pick<Run['brief'], 'criteria'> }
type Plan = Route & Pick<Run, 'budgetUsd'>

function artifactOf(steps: readonly Step[], attempt: number): Artifact | null {
  const draft = steps.findLast((s) => s.attempt === attempt && s.result?.kind === 'draft')
  return draft?.result?.kind === 'draft' ? draft.result.artifact : null
}

// The evaluation that ended an attempt: the review, or the check that stopped it from being reviewed.
function evaluationOf(steps: readonly Step[], attempt: number): Evaluation | null {
  const step = steps.findLast((s) => s.attempt === attempt && s.result?.kind === 'evaluation')
  return step?.result?.kind === 'evaluation' ? step.result.evaluation : null
}

// How the first draft did, by what judged that draft and nothing later. complete:
// every check and review it had to have ended in a verdict that still counts.
// problems: why a review doesn't count, or what is wrong with the parts in it.
// Null: it is still being judged, the user stopped it, or nothing ever judges it.
export type FirstDraft = { complete: boolean; passed: boolean; verdicts: Verdict[]; problems: string[] }
export function firstDraft(run: Judged & Pick<Run, 'status'>, all: readonly Step[]): FirstDraft | null {
  const isDraft = (s: Step) => s.status === 'done' && s.result?.kind === 'draft'
  const graph = workflowOf(run)
  const at = all.findIndex(isDraft)
  if (at < 0 || !Object.values(graph.nodes).some((n) => n.type === 'check' || n.type === 'review')) return null
  const revised = all.findIndex((s, i) => i > at && isDraft(s))
  // What came after the next draft says nothing about this one.
  const steps = revised < 0 ? all : all.slice(0, revised)
  const own = steps.slice(at + 1)
  const judges = judgesOf(own)
  const verdicts = judges.flatMap((j) => j.evaluation?.verdicts ?? [])
  const unproven = outdated(run, steps, judges)
  const clean = verdicts.every((v) => v.pass)
  // At a gate the user is asked whether it goes on, not whether it is good, so
  // what was fine up to there has not passed yet. ended: how the user left it.
  const atGate = (so: readonly Step[]) => replay(run, graph, so).at.some((t) => graph.nodes[t.node]!.type === 'human' && !acceptEnds(graph, t.node))
  const leftGate = (ended: 'revise' | 'cancel') => stopsIn(steps, at + 1).some((i) => {
    const { result } = steps[i]!
    return result?.kind === 'human' && result.decision === ended && atGate(steps.slice(0, i))
  })
  const sentBack = clean && revised >= 0 && leftGate('revise')
  const complete = unjudged(run, steps, at + 1).length === 0 && unproven.length === 0 && !sentBack
  if (revised < 0) {
    const undecided = clean && (run.status === 'waiting_human' ? atGate(steps) : leftGate('cancel'))
    const active = run.status === 'queued' || run.status === 'running' || run.status === 'waiting_child'
    if (undecided || (!complete && (active || run.status === 'cancelled'))) return null
  }
  const last = own.findLast((s) => s.result?.kind === 'invalid_review')?.result
  const passed = complete && clean
  const parts = partsLeft(run, steps, at, judges, passed).map((f) => `${f.title}.`)
  const problems = [...(last?.kind === 'invalid_review' ? last.problems : []), ...unproven.map((f) => `${f.title}: ${f.findings[0]!.problem}.`)]
  return { complete, passed: passed && parts.length === 0, verdicts, problems: complete ? parts : problems }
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

// Each check and review that looked at a draft, with its last verdict. One can't
// clear what another found. evaluation is null when it never gave a usable one.
type Judge = { step: Step; evaluation: Evaluation | null }
function judgesOf(steps: readonly Step[]): Judge[] {
  const judges = new Map<string, Judge>()
  for (const step of steps) {
    if ((step.node !== 'check' && step.node !== 'review') || step.status === 'running' || step.status === 'deferred' || step.status === 'cancelled') continue
    const name = step.nodeId ?? step.node
    const evaluation = step.status === 'done' && step.result?.kind === 'evaluation' ? step.result.evaluation : null
    judges.set(name, evaluation ? { step, evaluation } : judges.get(name) ?? { step, evaluation })
  }
  return [...judges.values()]
}
const failuresOf = ({ evaluation }: Judge): Failure[] => (evaluation ? failing(evaluation).map(({ title, findings }) => ({ title, findings })) : [])

const NOT_REVIEWED: Failure = { title: 'It was never reviewed', findings: [] }
const NOT_CHECKED: Failure = { title: 'A check of the file never finished', findings: [] }

const STOPPED: Failure = {
  title: 'The work on it was stopped early', findings: [{ quote: '', problem: 'The workflow was not done with it', fix: 'Let it finish.' }],
}

// What these helpers need to know of a run to follow its workflow.
type Judged = Pick<Run, 'brief' | 'workflow' | 'maxAttempts'>

// The judging a draft had to have and didn't get, on the way its workflow really
// went. from is the step after the draft. A review on another way isn't missing.
function unjudged(run: Judged, steps: readonly Step[], from: number): Failure[] {
  const judges = judgesOf(steps.slice(from))
  if (judges.length === 0) return [NOT_REVIEWED]
  const broken = new Set(judges.filter((j) => !j.evaluation).map((j) => (j.step.node === 'review' ? NOT_REVIEWED : NOT_CHECKED)))
  if (broken.size) return [...broken]
  const graph = workflowOf(run)
  const seen = new Set(judges.map((j) => j.step.nodeId ?? j.step.node))
  // The workflow can have been at its next check or review when the user, or the end of the money, stopped it.
  const cut = [...stopsIn(steps, from), steps.length].flatMap((at) => replay(run, graph, steps.slice(0, at)).at.map((t) => t.node))
  return [...new Set(cut)].filter((name) => !seen.has(name)).flatMap((name) => {
    const { type } = graph.nodes[name]!
    if (type !== 'review' && type !== 'check') return []
    return [{ title: `A required ${type} never ran`, findings: [{ quote: '', problem: `The work stopped before "${name}"`, fix: `Have the ${type} done.` }] }]
  })
}

// Where the user stepped in, from this step on.
const stopsIn = (steps: readonly Step[], from: number): number[] =>
  steps.flatMap((s, at) => (at >= from && s.status === 'done' && s.result?.kind === 'human' ? [at] : []))

// True when a file that had passed so far still had to be worked on, and the money
// ran out first. Saying yes to go on doesn't make the file finished. Once the
// workflow offered it as finished, what the user asks for after that is extra.
function stoppedEarly(run: Judged, steps: readonly Step[], from: number): boolean {
  const graph = workflowOf(run)
  for (const at of stopsIn(steps, from)) {
    const names = replay(run, graph, steps.slice(0, at)).at.map((t) => t.node)
    if (names.some((n) => acceptEnds(graph, n))) return false
    if (names.some((n) => graph.nodes[n]!.type === 'draft')) return true
  }
  return false
}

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

export function humanNotes(steps: readonly Step[]): string[] {
  return steps.flatMap((s) => (s.result?.kind === 'human' && s.result.note ? [s.result.note] : []))
}

function revisionOf(steps: readonly Step[], last: number): Revision {
  return {
    previous: artifactOf(steps, last),
    failures: judgesOf(steps.filter((s) => s.attempt === last)).flatMap(failuresOf),
    notes: humanNotes(steps),
  }
}

// What an outcome tells the user when it leads to them or to the end.
function reasonOf(when: When | undefined, { result }: Step): Reason | null {
  if (when === 'unchanged' || when === 'stuck') return 'no_improvement'
  switch (result?.kind) {
    case 'missing': return 'missing_information'
    case 'invalid_review': return 'invalid_review'
    case 'evaluation': return result.evaluation.pass ? null : 'max_attempts'
    case 'child': return result.help.status === 'succeeded' ? null : 'part_failed'
    case 'human': return result.decision === 'accept' ? 'accepted' : null
    default: return null
  }
}

// One place the run is at. ok: the last task on the way here worked.
type Token = { node: string; ok: boolean; reason: Reason | null }
type State = { at: Token[]; ended: Extract<Action, { do: 'finish' }> | null }

function holds(when: When, run: Route, steps: readonly Step[], step: Step, sinceHuman: number): boolean {
  const { result } = step
  if (!result) return false
  switch (result.kind) {
    case 'draft': {
      if (when === 'drafted') return true
      const before = artifactOf(steps, step.attempt - 1)
      // A person's note may need no change to the file, so only the reviewer's loop stops here.
      const byHuman = steps.slice(0, -1).findLast((s) => s.result?.kind !== 'help' && s.result?.kind !== 'child')?.node === 'human'
      return when === 'unchanged' && before !== null && result.artifact?.sha256 === before.sha256 && !byHuman
    }
    case 'evaluation': {
      const passed = result.evaluation.pass && artifactOf(steps, step.attempt) !== null
      if (when === 'passed') return passed
      if (when === 'unreviewed') return passed && run.brief.criteria.length === 0
      if (passed) return false
      if (when === 'drafts_used_up') return sinceHuman >= run.maxAttempts
      const before = sinceHuman > 1 ? evaluationOf(steps, step.attempt - 1) : null
      return when === 'failed' || (when === 'stuck' && before !== null && isStuck(before, result.evaluation))
    }
    case 'missing': return when === 'missing'
    case 'invalid_review': return when === 'invalid'
    case 'human': return when === result.decision
    case 'child': return when === (result.help.status === 'succeeded' ? 'succeeded' : 'failed')
    case 'help': return false
  }
}

const isDone = (s: Step) => s.status === 'done'
const isBroken = (s: Step) => s.status === 'error' || s.status === 'interrupted'

// Tries of one step before a technical failure ends the run. Never counts as a draft.
const MAX_TRIES = 3

function replay(run: Route, graph: Workflow, all: readonly Step[]): State {
  const state: State = { at: [], ended: null }
  // How often each limited arrow was taken since the user last stepped in.
  const taken = new Map<Arrow, number>()
  // Broken steps, and failed tasks, since the node last got somewhere.
  const failures = new Map<string, number>()
  let attempt = 1
  let humanAt = 0

  const end = (status: 'succeeded' | 'failed' | 'cancelled', reason: Reason) => (state.ended = { do: 'finish', status, reason })
  const enter = (to: readonly string[], ok: boolean, reason: Reason | null) => {
    for (const name of to) {
      const node = graph.nodes[name]!
      if (node.type === 'end') end(node.status, reason ?? (node.status === 'succeeded' ? 'passed' : 'part_failed'))
      else state.at.push({ node: name, ok, reason })
    }
    // Once every branch is at the join it goes on, one time.
    const join = state.at[0]?.node
    if (!join || graph.nodes[join]!.type !== 'join' || state.at.some((t) => t.node !== join)) return
    const good = state.at.every((t) => t.ok)
    state.at = []
    leave(join, good, () => (good ? null : 'part_failed'), (when) => when === undefined || when === (good ? 'all_succeeded' : 'any_failed'))
  }
  const leave = (name: string, ok: boolean, reason: (when: When | undefined) => Reason | null, is: (when: When | undefined) => boolean) => {
    const arrows = arrowsOf(graph.nodes[name]!)
    const arrow = arrows.find((a) => is(a.when)
      && (a.atMost === undefined || (a.atMost === 'drafts' ? attempt - humanAt < run.maxAttempts : (taken.get(a) ?? 0) < a.atMost)))
    if (!arrow) return end('failed', 'fatal_error')
    if (!arrow.to.includes(name)) for (const a of arrows) if (a.to.includes(name)) taken.delete(a)
    taken.set(arrow, (taken.get(arrow) ?? 0) + 1)
    enter(arrow.to, ok, reason(arrow.when))
  }
  // True when the node may be tried again.
  const again = (name: string, tries: number) => {
    const n = (failures.get(name) ?? 0) + 1
    failures.set(name, n)
    return n < tries
  }
  const gone = (name: string) => {
    failures.delete(name)
    state.at = state.at.filter((t) => t.node !== name)
  }

  enter(graph.start, true, null)
  const steps: Step[] = []
  for (const step of all) {
    if (state.ended) break
    // Help belongs to the draft that asked for it. Older records have no names, and the standard nodes are named after what they do.
    const name = step.nodeId ?? (step.node === 'child' ? state.at[0]!.node : step.node)
    const node = graph.nodes[name]!
    if (step.status === 'error' || step.status === 'interrupted') {
      if (again(name, 'tries' in node && node.type !== 'task' ? node.tries : MAX_TRIES)) continue
      gone(name)
      // Only an arrow meant for errors: one without a condition is for work that got done.
      leave(name, false, () => 'fatal_error', (when) => when === 'error')
      continue
    }
    const { result } = step
    if (step.status !== 'done' || !result) continue
    steps.push(step)
    attempt = step.attempt
    if (isHelp(step)) {
      failures.delete(name)
      continue
    }
    if (result.kind === 'human') {
      if (result.decision === 'cancel') {
        end('cancelled', 'cancelled')
        continue
      }
      state.at = []
      taken.clear()
      failures.clear()
      humanAt = step.attempt
    }
    const ok = result.kind !== 'child' || result.help.status === 'succeeded'
    // Starting it again is for a failure. A cancelled or refused task would only end the same way.
    if (node.type === 'task' && result.kind === 'child' && result.help.status === 'failed' && again(name, node.tries)) continue
    gone(name)
    leave(name, ok, (when) => reasonOf(when, step), (when) => when === undefined || holds(when, run, steps, step, attempt - humanAt))
  }
  return state
}

// A draft that asked for help, or what came of it: the draft itself is still to be written.
const isHelp = (s: Step) => s.result?.kind === 'help' || (s.result?.kind === 'child' && s.nodeId === null)

function nextAttempt(steps: readonly Step[]): number {
  const last = steps.at(-1)
  if (!last) return 1
  // Going back to a draft that stopped to ask for help uses up no attempt, and neither does work before the first one.
  const began = steps.some((s) => s.result?.kind === 'draft' || s.result?.kind === 'missing' || s.result?.kind === 'help')
  return isHelp(last) || !began ? last.attempt : last.attempt + 1
}

function revisionFor(steps: readonly Step[], attempt: number): Revision | null {
  if (attempt > 1) return revisionOf(steps, attempt - 1)
  const notes = humanNotes(steps)
  return notes.length ? { previous: null, failures: [], notes } : null
}

// Everything that can go on now: one thing, or one per branch.
export function nextActions(run: Plan, all: readonly Step[]): Action[] {
  const graph = workflowOf(run)
  const { at, ended } = replay(run, graph, all)
  if (ended) return [ended]
  const steps = all.filter((s) => s.status === 'done')
  const last = steps.at(-1)
  const attempt = last?.attempt ?? 1
  const asked = steps.filter((s) => s.result?.kind === 'human' && s.result.decision === 'revise').length
  // Money is checked before every step a model runs, and the user can add more by asking for a revision.
  const overBudget = spent(all) >= run.budgetUsd * (1 + asked)
  const paid = (action: Action): Action => {
    if (!overBudget) return action
    const nodeId = Object.keys(graph.nodes).find((n) => acceptEnds(graph, n))
    return nodeId ? { do: 'ask', nodeId, attempt, reason: 'budget', question: null } : { do: 'finish', status: 'failed', reason: 'budget' }
  }
  return at.flatMap(({ node: nodeId, reason }): Action[] => {
    const node = graph.nodes[nodeId]!
    switch (node.type) {
      case 'draft': {
        if (last?.result?.kind === 'help') return [paid({ do: 'delegate', attempt, stepId: last.id, request: last.result.request })]
        const n = nextAttempt(steps)
        return [paid({ do: 'draft', nodeId, attempt: n, revision: revisionFor(steps, n) })]
      }
      case 'combine': return [{ do: 'combine', nodeId, attempt: nextAttempt(steps), parts: node.parts }]
      case 'check': return [{ do: 'check', nodeId, attempt, artifact: artifactOf(steps, attempt) }]
      case 'review': {
        const artifact = artifactOf(steps, attempt)
        // The user sent it here before anything was written.
        if (!artifact) return [{ do: 'finish', status: 'failed', reason: 'fatal_error' }]
        return [paid({ do: 'review', nodeId, attempt, artifact, problems: last?.result?.kind === 'invalid_review' ? last.result.problems : [] })]
      }
      case 'task': {
        const go = steps.filter((s) => s.nodeId === nodeId).length
        // A branch can't stop to ask while others work, so without money it counts as failed.
        return [{ do: 'task', nodeId, attempt, node, key: `${nodeId}#${go}`, refused: overBudget ? 'The task had reached its budget.' : null }]
      }
      case 'human': return [{ do: 'ask', nodeId, attempt, reason: reason ?? 'approval', question: node.ask ?? null }]
      // A join waits, and a run that reached an end has no node left.
      case 'join':
      case 'end': return []
    }
  })
}

// True for a person who decides on the finished work, not on whether to go on.
function acceptEnds(graph: Workflow, nodeId: string): boolean {
  const node = graph.nodes[nodeId]!
  const arrow = node.type === 'human' ? node.next.find((a) => a.when === undefined || a.when === 'accept') : undefined
  return arrow !== undefined && graph.nodes[arrow.to[0]!]!.type === 'end'
}

// What the user is asked, for a run that waits for them.
export function askOf(run: Plan, steps: readonly Step[]): { nodeId: string; question: string | null; final: boolean } | null {
  const [action] = nextActions(run, steps)
  return action?.do === 'ask' ? { nodeId: action.nodeId, question: action.question, final: acceptEnds(workflowOf(run), action.nodeId) } : null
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

// What came of one of the workflow's tasks, the last time it ran.
export function partOf(steps: readonly Step[], nodeId: string): HelpResult | null {
  const step = steps.findLast((s) => s.nodeId === nodeId && s.result?.kind === 'child')
  return step?.result?.kind === 'child' ? step.result.help : null
}

export function helpOf(steps: readonly Step[]): HelpResult[] {
  // A task the workflow did again replaces what it made before.
  return steps.flatMap((s, i) => (s.result?.kind === 'child' && !(s.nodeId && steps.slice(i + 1).some((x) => x.nodeId === s.nodeId)) ? [s.result.help] : []))
}

const UNKNOWN: Failure = {
  title: 'It is not known whether it passed',
  findings: [{ quote: '', problem: 'The record of how it was made is missing or incomplete', fix: 'Check it against a source.' }],
}
// What had not passed in the file of a finished task. No record is not a pass.
export const openIn = (help: HelpResult): Failure[] => (help.artifact ? help.failed ?? [UNKNOWN] : [])

// What is still wrong or unproven in the last draft, going by the records and not
// by how the run ended. Empty: it passed. The user can accept a draft that failed,
// and a joined file is only as good as the parts in it.
export function openFailures(run: Judged, steps: readonly Step[]): Failure[] {
  const drafts = steps.flatMap((s, at) => (s.status === 'done' && s.result?.kind === 'draft' && s.result.artifact ? [{ at, file: s.result.artifact }] : []))
  const last = drafts.at(-1)
  if (!last) return [NOT_REVIEWED]
  const own = steps.slice(last.at + 1)
  const judges = judgesOf(own)
  const wrong = [...judges.flatMap(failuresOf), ...unjudged(run, steps, last.at + 1), ...outdated(run, steps, judges)]
  const failed = wrong.length === 0 && stoppedEarly(run, steps, last.at + 1) ? [STOPPED] : wrong
  const before = drafts.at(-2)
  // A draft can stop before it is judged. What was wrong with the one before it still
  // stands, and that is all there is to say when it is the same file.
  if (judges.length === 0 && before) {
    const old = judgesOf(steps.slice(before.at + 1, last.at)).flatMap(failuresOf)
    if (old.length) return before.file.sha256 === last.file.sha256 ? old : [...old, ...failed]
  }
  return [...failed, ...partsLeft(run, steps, last.at, judges, failed.length === 0)]
}

// What is missing or unproven among the parts of the draft at this place. A review
// that passed judged the joined file as a whole, with an accepted part as no
// source. It can't bring back a missing one.
function partsLeft(run: Pick<Run, 'workflow'>, steps: readonly Step[], at: number, judges: readonly Judge[], passed: boolean): Failure[] {
  const { gone, accepted } = partsIn(run, steps, at)
  return [...gone, ...(passed && judges.some((j) => j.step.node === 'review') ? [] : accepted)]
}

// What the draft at this place took from other tasks, when will-bot joined it from
// their files: those parts and no others, as they were at that moment.
function partsIn(run: Pick<Run, 'workflow'>, steps: readonly Step[], at: number): { gone: Failure[]; accepted: Failure[] } {
  const node = workflowOf(run).nodes[steps[at]!.nodeId ?? '']
  const parts = node?.type === 'combine' ? node.parts.map((id) => ({ id, help: partOf(steps.slice(0, at), id) })) : []
  return {
    gone: parts.flatMap(({ id, help }) => (help?.artifact ? [] : [{
      title: `The part "${id}" is missing`, findings: [{ quote: '', problem: help ? `${help.employee} did not deliver it: ${help.text}` : 'It was never made.', fix: 'Have it made.' }],
    }])),
    accepted: parts.flatMap(({ help }) => (help?.artifact ? openIn(help).map((f) => ({ ...f, title: `${help.artifact!.name}: ${f.title}` })) : [])),
  }
}

// Before accepted files were kept apart, a review could take one as a source. What
// passed that way is not proven. Each review goes by the help there was at that moment.
function outdated(run: Pick<Run, 'brief'>, steps: readonly Step[], judges: readonly Judge[]): Failure[] {
  const used = new Set(judges.flatMap(({ step }) => {
    if (step.node !== 'review') return []
    const { brief } = withHelp(run, helpOf(steps.slice(0, steps.indexOf(step))))
    const proven = new Set(brief.sources.map((s) => s.sha256))
    const unproven = new Map(brief.background.filter((b) => !proven.has(b.file.sha256)).map((b) => [b.file.sha256, b.file.name]))
    return step.context.flatMap((p) => (p.what === 'Source' && unproven.get(p.sha256)) || [])
  }))
  return used.size ? [{ title: 'Its review counted an unproven file as a source', findings: [{ quote: '', problem: [...used].join(', '), fix: 'Have it reviewed again.' }] }] : []
}

// How a finished run ended, with what had not passed.
export function endWords(run: Judged & Pick<Run, 'status' | 'reason'>, steps: readonly Step[]): string {
  const words = REASON_WORDS[run.reason ?? (run.status === 'succeeded' ? 'passed' : 'fatal_error')]
  const failed = run.status === 'succeeded' ? openFailures(run, steps) : []
  if (failed.length === 0) return words
  const lead = run.reason === 'accepted' ? words : 'The file passed its last check, but not everything in it did.'
  return `${lead} Not passed: ${failed.map((f) => (f.findings[0] ? `${f.title} (${f.findings[0].problem.replace(/[.\s]+$/, '')})` : f.title)).join('; ')}.`
}

// The outcome of a task from before it was kept with the result, taken from the
// task's own records. child is null when they are gone.
export function recoverHelp(help: HelpResult, child: Run | null, steps: readonly Step[]): HelpResult {
  if (!help.artifact) return { ...help, failed: [] }
  if (child?.status !== 'succeeded' || latestArtifact(steps)?.sha256 !== help.artifact.sha256) return { ...help, failed: [UNKNOWN], text: `${UNKNOWN.title}. ${UNKNOWN.findings[0]!.problem}.` }
  const failed = openFailures(child, steps)
  return { ...help, failed, notes: failed.length ? humanNotes(steps) : [], text: endWords(child, steps) }
}

// The same for what a task was given. Files that others made for its parent went
// in as sources, also the ones that had only been accepted.
export function recoverBrief(brief: Run['brief'], parent: Run | null, before: readonly Step[]): Run['brief'] {
  if (!parent) return brief
  const { brief: given } = withHelp(parent, helpOf(before))
  const proven = new Set(given.sources.map((s) => s.sha256))
  const unproven = new Map(given.background.filter((b) => !proven.has(b.file.sha256)).map((b) => [b.file.sha256, b]))
  return {
    ...brief,
    sources: brief.sources.filter((s) => !unproven.has(s.sha256)),
    background: brief.sources.flatMap((file) => (unproven.has(file.sha256) ? [{ ...unproven.get(file.sha256)!, file }] : [])),
  }
}

// The sources, plus the files other employees made for this task. One that passed
// its own review counts as a source. One the user accepted without that is only
// background, or a claim nobody could prove would prove itself one task later.
export function withHelp<T extends Pick<Run, 'brief'>>(run: T, help: readonly HelpResult[]): T {
  const sources = [...run.brief.sources]
  const background = [...run.brief.background]
  for (const h of help) {
    const { status, artifact, employee, notes } = h
    const failed = openIn(h)
    if (status !== 'succeeded' || !artifact) continue
    let name = artifact.name
    const taken = [...sources, ...background.map((b) => b.file)].map((f) => f.name.toLowerCase())
    for (let n = 2; taken.includes(name.toLowerCase()); n++) name = `${n}-${artifact.name}`
    if (failed.length) background.push({ file: { ...artifact, name }, from: employee, failed, notes })
    else sources.push({ ...artifact, name })
  }
  return { ...run, brief: { ...run.brief, sources, background } }
}

// How often one task may ask other employees for something.
export const MAX_HELP = 2

// Why an employee may not be given a task. chain is everyone already working on
// it, from whoever first assigned it down to whoever is assigning now.
export const MAX_DEPTH = 3
// own: a workflow may hand a part to the employee who runs it.
export function refuseDelegation(chain: readonly string[], target: string, own = false): string | null {
  const self = chain.at(-1) === target
  if (self && !own) return "An employee can't assign a task to itself."
  if (!self && chain.includes(target)) return 'That employee is already waiting on this task, so it would go in a circle.'
  if (chain.length > MAX_DEPTH) return `A task can be passed on at most ${MAX_DEPTH} times.`
  return null
}
