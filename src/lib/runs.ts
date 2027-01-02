import { z } from 'zod'
import { WorkflowSchema } from './graph'

// The records of a tracked task: one run, its steps, and what each step left.
// Pure types, shared by the engine, the store and the UI.

export const DEFAULT_MAX_ATTEMPTS = 3
export const DEFAULT_BUDGET_USD = 5

export const RUN_STATUSES = ['queued', 'running', 'waiting_child', 'waiting_human', 'succeeded', 'failed', 'cancelled'] as const
export type RunStatus = (typeof RUN_STATUSES)[number]

export const REASONS = [
  'passed', 'accepted', 'max_attempts', 'no_improvement', 'missing_information', 'invalid_review', 'budget', 'fatal_error', 'cancelled',
  'approval', 'part_failed',
] as const
export type Reason = (typeof REASONS)[number]

// A file kept as it was. The path is inside will-bot's own run folder.
export const ArtifactSchema = z.object({ name: z.string(), path: z.string(), sha256: z.string(), bytes: z.number().int().nonnegative() })
export type Artifact = z.infer<typeof ArtifactSchema>

// One thing the deliverable must meet, from the playbook, verify.md or will-bot.
export const CriterionSchema = z.object({ id: z.string(), title: z.string(), text: z.string() })
export type Criterion = z.infer<typeof CriterionSchema>

// A limit code can check: the count of something in one section, or the whole file.
export const LimitSchema = z.object({
  kind: z.enum(['words', 'characters', 'links', 'hashtags']),
  section: z.string().nullable(),
  min: z.number().int().nonnegative(),
  max: z.number().int().nonnegative(),
})
export type Limit = z.infer<typeof LimitSchema>
export const RulesSchema = z.object({ sections: z.array(z.string()), limits: z.array(LimitSchema) })
export type Rules = z.infer<typeof RulesSchema>

// Something an employee or the handbook remembers. keep is false when it has
// nothing to do with the task.
export const NoteSchema = z.object({ of: z.enum(['author', 'reviewer', 'user']), date: z.string(), text: z.string(), keep: z.boolean() })
export type Note = z.infer<typeof NoteSchema>

export const FindingSchema = z.object({ quote: z.string(), problem: z.string(), fix: z.string() })
export type Finding = z.infer<typeof FindingSchema>
export const FailureSchema = z.object({ title: z.string(), findings: z.array(FindingSchema) })
export type Failure = z.infer<typeof FailureSchema>

// A file the user accepted though it had not passed. It shows what was made, but
// nothing in it counts as proven. notes is what the user said about it, which does.
export const BackgroundSchema = z.object({ file: ArtifactSchema, from: z.string(), failed: z.array(FailureSchema), notes: z.array(z.string()) })
export type Background = z.infer<typeof BackgroundSchema>

// A report whose numbers will-bot's own code works out from one export. rules is
// the version of the column and code meanings it started with.
export const REPORTS = ['work-order-backlog'] as const
export const ReportRequestSchema = z.object({ kind: z.enum(REPORTS), pull: z.string(), environment: z.string(), site: z.string(), cutoff: z.string(), rules: z.string() })
export type ReportRequest = z.infer<typeof ReportRequestSchema>

// Everything a run was asked to do, fixed when it starts, so a later edit to a
// playbook or a source never changes a run half way.
export const BriefSchema = z.object({
  goal: z.string(),
  details: z.string(),
  deliverable: z.string(),
  playbook: z.object({ file: z.string(), text: z.string() }).nullable(),
  sources: z.array(ArtifactSchema),
  background: z.array(BackgroundSchema).default([]),
  rules: RulesSchema,
  // What the reviewer does before it judges, from the top of verify.md.
  reviewGuide: z.string(),
  // Empty means no reviewer: code checks alone decide.
  criteria: z.array(CriterionSchema),
  // What was remembered when it started. Null on tasks from before this was kept.
  notes: z.array(NoteSchema).nullable().default(null),
  report: ReportRequestSchema.nullable().default(null),
  // The client workspace it was started in. Null outside one.
  workspace: z.string().nullable().default(null),
})
export type Brief = z.infer<typeof BriefSchema>

export const MAX_SCORE = 3
export const PASS_SCORE = 2
export const VerdictSchema = z.object({
  id: z.string(),
  title: z.string(),
  by: z.enum(['code', 'reviewer']),
  score: z.number().int().min(0).max(MAX_SCORE),
  pass: z.boolean(),
  evidence: z.string(),
  findings: z.array(FindingSchema),
})
export type Verdict = z.infer<typeof VerdictSchema>

export const EvaluationSchema = z.object({ pass: z.boolean(), verdicts: z.array(VerdictSchema) })
export type Evaluation = z.infer<typeof EvaluationSchema>

export const HUMAN_DECISIONS = ['accept', 'revise', 'cancel'] as const
export type HumanDecision = (typeof HUMAN_DECISIONS)[number]

// A separate piece of the work that another employee should make first.
export const HelpRequestSchema = z.object({ to: z.string(), goal: z.string(), details: z.string(), deliverable: z.string() })
export type HelpRequest = z.infer<typeof HelpRequestSchema>

// How that went. refused: will-bot never started it.
export const HelpResultSchema = z.object({
  runId: z.string().nullable(),
  // Planned by the workflow, not asked for by a draft.
  planned: z.boolean().default(false),
  employee: z.string(),
  goal: z.string(),
  status: z.enum(['succeeded', 'failed', 'cancelled', 'refused']),
  artifact: ArtifactSchema.nullable(),
  text: z.string(),
  // What had not passed in the file, and what the user said when they accepted it.
  // Empty: it passed. Null: from before this was kept, which says nothing either way.
  failed: z.array(FailureSchema).nullable().default(null),
  notes: z.array(z.string()).default([]),
})
export type HelpResult = z.infer<typeof HelpResultSchema>

export const StepResultSchema = z.discriminatedUnion('kind', [
  // artifact is null when the employee said it was done but left no file.
  z.object({ kind: z.literal('draft'), artifact: ArtifactSchema.nullable(), summary: z.string() }),
  z.object({ kind: z.literal('missing'), questions: z.array(z.string()) }),
  z.object({ kind: z.literal('evaluation'), evaluation: EvaluationSchema }),
  z.object({ kind: z.literal('help'), request: HelpRequestSchema }),
  z.object({ kind: z.literal('child'), help: HelpResultSchema }),
  // The reviewer broke its own rules, such as quoting text that isn't there.
  z.object({ kind: z.literal('invalid_review'), problems: z.array(z.string()) }),
  z.object({ kind: z.literal('human'), decision: z.enum(HUMAN_DECISIONS), note: z.string(), by: z.enum(['user', 'employee']) }),
])
export type StepResult = z.infer<typeof StepResultSchema>

export const NODES = ['draft', 'check', 'review', 'child', 'combine', 'human'] as const
export type NodeId = (typeof NODES)[number]

export const TokensSchema = z.object({ input: z.number(), cacheWrite: z.number(), cacheRead: z.number(), output: z.number() })
export type Tokens = z.infer<typeof TokensSchema>

// What a step was given, so the trace can say why it did what it did.
export const ContextPieceSchema = z.object({ what: z.string(), source: z.string(), chars: z.number().int(), sha256: z.string(), leftOut: z.boolean().default(false) })
export type ContextPiece = z.infer<typeof ContextPieceSchema>

// interrupted: will-bot stopped mid-step. deferred: the plan limit was reached, which is nobody's failure.
export const STEP_STATUSES = ['running', 'done', 'error', 'interrupted', 'deferred', 'cancelled'] as const
export const StepSchema = z.object({
  id: z.string(),
  runId: z.string(),
  node: z.enum(NODES),
  // Its name in the workflow. Null for help a draft asked for, and on steps from before workflows had names.
  nodeId: z.string().nullable().default(null),
  attempt: z.number().int().positive(),
  status: z.enum(STEP_STATUSES),
  employeeId: z.string().nullable(),
  model: z.string().nullable(),
  context: z.array(ContextPieceSchema),
  result: StepResultSchema.nullable(),
  error: z.string().nullable(),
  sessionId: z.string().nullable(),
  costUsd: z.number(),
  tokens: TokensSchema,
  startedAt: z.string(),
  endedAt: z.string().nullable(),
})
export type Step = z.infer<typeof StepSchema>

// What a waiting task wants from the user. A decision names its id, so it lands
// only on the question, and the draft, the user was looking at.
export const RunAskSchema = z.object({
  id: z.string(),
  at: z.string(),
  // The version of the draft it is about. Null when there is none yet.
  draft: z.string().nullable(),
  // Whether the user's phone still has to hear about it.
  notice: z.enum(['pending', 'sent']).nullable(),
})
export type RunAsk = z.infer<typeof RunAskSchema>

export const RunSchema = z.object({
  id: z.string(),
  // Shared by a task and everything delegated from it.
  taskId: z.string(),
  parentRunId: z.string().nullable(),
  // The step that asked for it, so a restart finds the same child again.
  parentStepId: z.string().nullable().default(null),
  // Who asked, and hears back. Null when the user started it directly.
  requesterId: z.string().nullable(),
  employeeId: z.string(),
  reviewerId: z.string().nullable(),
  status: z.enum(RUN_STATUSES),
  reason: z.enum(REASONS).nullable(),
  brief: BriefSchema,
  // Fixed at the start like the brief. Null is the standard one: write, check, review, revise.
  workflow: WorkflowSchema.nullable().default(null),
  maxAttempts: z.number().int().positive(),
  budgetUsd: z.number().positive(),
  // Where the finished file was put for the user.
  deliveredPath: z.string().nullable(),
  // The status the requester was last told about, so a restart tells it once.
  reported: z.enum(RUN_STATUSES).nullable(),
  // Set exactly while the status is waiting_human.
  ask: RunAskSchema.nullable().default(null),
  // A tracked item from before the task itself said what it waits for, until that item is closed.
  itemId: z.string().nullable(),
  // When the user took the finished task off the dashboard. The task and its file stay.
  clearedAt: z.string().nullable().default(null),
  createdAt: z.string(),
  updatedAt: z.string(),
})
export type Run = z.infer<typeof RunSchema>

export type RunEvent = { id: number; runId: string; stepId: string | null; at: string; type: string; data: Record<string, unknown> }
// children: the tasks it gave to others, oldest first, each with its own trace.
export type RunTrace = { run: Run; steps: Step[]; events: RunEvent[]; children: RunTrace[] }

// One line of an employee's task list.
export type RunSummary = Pick<Run, 'id' | 'status' | 'reason' | 'createdAt' | 'deliveredPath'> & { goal: string; employee: string; requester: string | null }

export const NO_TOKENS: Tokens = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 }

export function isOver(status: RunStatus): boolean {
  return status === 'succeeded' || status === 'failed' || status === 'cancelled'
}

export function spent(steps: readonly Step[]): number {
  return steps.reduce((sum, s) => sum + s.costUsd, 0)
}

export const addTokens = (a: Tokens, b: Tokens): Tokens => ({
  input: a.input + b.input, cacheWrite: a.cacheWrite + b.cacheWrite, cacheRead: a.cacheRead + b.cacheRead, output: a.output + b.output,
})

export function tokensOf(steps: readonly Step[]): Tokens {
  return steps.reduce((sum, s) => addTokens(sum, s.tokens), NO_TOKENS)
}

export const thousands = (n: number) => (n < 1000 ? String(n) : `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`)
export const tokenWords = (t: Tokens) => `${thousands(t.input + t.cacheWrite)} new, ${thousands(t.cacheRead)} reused, ${thousands(t.output)} written`

export const REASON_WORDS: Record<Reason, string> = {
  passed: 'Passed every check.',
  accepted: 'You accepted it as it is.',
  max_attempts: 'It still fails a check after the last allowed draft.',
  no_improvement: 'The last revision fixed nothing.',
  missing_information: 'Something needed for the task is missing.',
  invalid_review: 'It has no review that can be trusted.',
  budget: 'It reached its budget.',
  fatal_error: 'It kept failing for a technical reason.',
  cancelled: 'It was cancelled.',
  approval: 'The workflow needs your OK before it goes on.',
  part_failed: 'A part of the work failed.',
}
