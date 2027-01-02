import { z } from 'zod'
import type { LastLine } from './chatlog'
import type { Contract } from './employee'
import { AttachmentSchema } from './context'
import { QuestionSchema } from './questions'
import { TASK_KINDS } from './router'
import { TokensSchema } from './runs'
import { TaskEntrySchema } from './tasks'

export type { Answers, Question } from './questions'

export type BotId = string
export const MAX_BOTS = 20

export const MODELS = ['haiku', 'sonnet', 'opus'] as const
export const ModelSchema = z.enum(MODELS).nullable()
export type Model = z.infer<typeof ModelSchema>

// Unknown keys from older files (tools, access, hire) are dropped by z.object.
// folder, browser and router have per-bot defaults that store.ts fills in.
export const StoredBotSchema = z.object({
  id: z.string(),
  name: z.string(),
  job: z.string(),
  // The starter template this employee was hired from, if any. Kept through renames.
  template: z.string().nullable().default(null),
  folder: z.string().optional(),
  // Absolute folders the session may also use, beside the working folder.
  extraFolders: z.array(z.string()).default([]),
  model: ModelSchema.default(null),
  browser: z.boolean().optional(),
  router: z.boolean().optional(),
  paused: z.boolean(),
  // When the user retired it. It keeps everything it had and can't start anything.
  retiredAt: z.string().nullable().default(null),
  // Kept at the top of the roster.
  pinned: z.boolean().default(false),
  // Works as always, but is listed apart from the team in the sidebar. Dr Egg is unless the user shows him.
  hidden: z.boolean().optional(),
  builtin: z.literal('chief').nullable(),
  // Who it reports to. Null means the Chief.
  managerId: z.string().nullable().default(null),
  // Set at hire for an employee that may use only one Google Drive folder. It is
  // kept here, not read from the marketplace, so the lock outlives its entry.
  drive: z.object({ folder: z.string().nullable() }).nullable().default(null),
  createdAt: z.string(),
})
export type Bot = Required<z.infer<typeof StoredBotSchema>>
export const BotsFileSchema = z.array(StoredBotSchema)

export type BotStatus = 'paused' | 'needs_approval' | 'working' | 'idle'
export type BotView = Bot & {
  status: BotStatus
  statusLine: string
  delegatedBy: BotId | null
  last: LastLine | null
  lastReplyAt: string | null
  // Approvals and questions waiting in its chat, plus tracked items that need the user.
  needs: number
  // The marketplace picture, or null for initials.
  avatar: string | null
  // Hired from an entry that is no longer in the catalog, so it has no playbooks.
  pluginMissing: boolean
  contract: Contract
}

export const ApprovalStateSchema = z.enum(['pending', 'allowed', 'denied', 'expired'])

export const ChatItemSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('user'),
    id: z.string(),
    text: z.string(),
    attachments: z.array(AttachmentSchema).optional(),
    // The teammate who sent it; absent when the user wrote it.
    from: z.string().optional(),
    // How many messages in a row nobody but employees sent. Absent after the user's.
    hops: z.number().int().optional(),
    // The employee whose chat the work started in, when that is another one.
    origin: z.string().optional(),
    phone: z.literal(true).optional(),
    at: z.string(),
  }),
  z.object({
    kind: z.literal('assistant'),
    id: z.string(),
    botId: z.string(),
    text: z.string(),
    // The fixed first message of a marketplace employee, written at hire.
    welcome: z.literal(true).optional(),
    at: z.string(),
  }),
  z.object({
    kind: z.literal('activity'),
    id: z.string(),
    botId: z.string(),
    label: z.string(),
    // Something the user should see, so the chat doesn't fold it into the steps.
    notice: z.literal(true).optional(),
    // The tool input and its result, each truncated to 4,000 characters.
    detail: z.object({ input: z.string(), output: z.string().optional(), isError: z.boolean().optional() }).optional(),
    at: z.string(),
  }),
  z.object({
    kind: z.literal('approval'),
    id: z.string(),
    botId: z.string(),
    // The prompt sentence, as Claude Code words it.
    action: z.string(),
    detail: z.string().nullable().default(null),
    // Preformatted text: the plan for ExitPlanMode, else the raw input when Claude Code sent no title.
    body: z.string().nullable().default(null),
    plan: z.boolean().default(false),
    // The body is what the user decides on, so it shows without a click and is never cut short.
    review: z.literal(true).optional(),
    state: ApprovalStateSchema,
    at: z.string(),
  }),
  z.object({
    kind: z.literal('question'),
    id: z.string(),
    botId: z.string(),
    questions: z.array(QuestionSchema),
    answers: z.record(z.string(), z.string()).nullable(),
    state: z.enum(['pending', 'answered', 'expired']),
    at: z.string(),
  }),
  z.object({ kind: z.literal('error'), id: z.string(), text: z.string(), at: z.string() }),
  z.object({
    kind: z.literal('route'),
    id: z.string(),
    botId: z.string(),
    taskKind: z.enum(TASK_KINDS).nullable(),
    playbook: z.string().nullable().default(null),
    model: z.enum(MODELS),
    reason: z.string(),
    changed: z.boolean(),
    at: z.string(),
  }),
  // Marks the message after it as sent by a routine.
  z.object({ kind: z.literal('routine'), id: z.string(), botId: z.string(), routineId: z.string(), name: z.string(), at: z.string() }),
  // One per Claude Code session (id `tasks:<sessionId>`), replaced in place as the list changes.
  z.object({ kind: z.literal('tasks'), id: z.string(), botId: z.string(), items: z.array(TaskEntrySchema), at: z.string() }),
])
export type ChatItem = z.infer<typeof ChatItemSchema>
export type ApprovalItem = Extract<ChatItem, { kind: 'approval' }>
export type QuestionItem = Extract<ChatItem, { kind: 'question' }>
export type ActivityItem = Extract<ChatItem, { kind: 'activity' }>
export type RouteItem = Extract<ChatItem, { kind: 'route' }>
export type TasksItem = Extract<ChatItem, { kind: 'tasks' }>

export const ChatSchema = z.object({
  // Absent on an employee's first chat until another one is started.
  id: z.string().optional(),
  botId: z.string(),
  sessionId: z.string().nullable(),
  // The file the next conversation carries on from, until it has answered.
  handoff: z.string().optional(),
  items: z.array(ChatItemSchema),
})
export type Chat = z.infer<typeof ChatSchema>
// One row in the list of an employee's other chats; at is when it was last used.
export type PastChat = { id: string; title: string; at: string }

export type StreamEvent =
  | { type: 'item'; item: ChatItem }
  | { type: 'item_update'; item: ChatItem }
  | { type: 'status' }
  // The employee moved to another chat, so what is on screen is from the old one.
  | { type: 'chat' }
  | { type: 'routines' }
  | { type: 'items' }

export const MemoryEntrySchema = z.object({ date: z.string(), text: z.string() })
export type MemoryEntry = z.infer<typeof MemoryEntrySchema>

export const HandbookVersionSchema = z.object({
  version: z.number().int().positive(),
  savedAt: z.string(),
  by: z.string().min(1), // 'user' | 'seed' | BotId of the employee that saved it
  howWeWork: z.string(),
  aboutMe: z.array(MemoryEntrySchema),
  restoredFrom: z.number().int().positive().optional(),
})
export type HandbookVersion = z.infer<typeof HandbookVersionSchema>
export const HandbookFileSchema = z.object({ versions: z.array(HandbookVersionSchema) })
export type Handbook = Pick<HandbookVersion, 'howWeWork' | 'aboutMe'>

export type Connector = { name: string; status: string; tools: number }
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type Effort = (typeof EFFORTS)[number]
// As Claude Code reports each model: its name with version (opus → "Opus 5.5")
// and the effort levels it supports.
export type ModelOption = { name: string; efforts: Effort[] }
export type ModelCatalog = Partial<Record<NonNullable<Model> | 'fable' | 'default', ModelOption>>
// onlyFor is empty when the plugin loads for every employee.
export type PluginInfo = { name: string; onlyFor: BotId[] }
// The Claude account employees run on.
export type Account = { email?: string; organization?: string; plan?: string }
export type Capabilities = { plugins: PluginInfo[]; skills: string[]; connectors: Connector[]; models: ModelCatalog; account?: Account } | { error: string }

// Saved tests for an employee's playbooks. expectPlaybook is a file name in
// playbooks/ ("tracker-lookup.md"), or null when the employee should answer
// directly with no playbook.
export const EvalTestSchema = z.object({
  id: z.string(),
  input: z.string(),
  expectPlaybook: z.string().nullable(),
  lookFor: z.string(),
  createdAt: z.string(),
  // A tracked task to do again and review. Null for a routing test, which asks
  // only for the plan.
  runId: z.string().nullable().default(null),
})
export const TestKindSchema = z.enum(['routing', 'task'])
export type TestKind = z.infer<typeof TestKindSchema>
export type EvalTest = z.infer<typeof EvalTestSchema>
export const GradeSchema = z.object({ pass: z.boolean(), reason: z.string() })
export type Grade = z.infer<typeof GradeSchema>
export const EvalResultSchema = z.object({
  testId: z.string(),
  kind: TestKindSchema.default('routing'),
  input: z.string(),
  expectPlaybook: z.string().nullable(),
  // Playbook files the employee Read, in order.
  opened: z.array(z.string()),
  routed: z.boolean(),
  grade: GradeSchema.nullable(),
  pass: z.boolean(),
  reply: z.string(),
  // Null for routing tests and for runs from before this was kept.
  tokens: TokensSchema.nullable().default(null),
  costUsd: z.number(),
  error: z.string().nullable(),
})
export type EvalResult = z.infer<typeof EvalResultSchema>
export const EvalRunSchema = z.object({
  id: z.string(),
  startedAt: z.string(),
  // null while the run is in progress, or when the server stopped mid-run.
  finishedAt: z.string().nullable(),
  model: z.string().nullable(),
  playbooksVersion: z.string().nullable(),
  total: z.number().int().nonnegative(),
  results: z.array(EvalResultSchema),
})
export type EvalRun = z.infer<typeof EvalRunSchema>
// runs are newest first.
export const EvalFileSchema = z.object({ tests: z.array(EvalTestSchema), runs: z.array(EvalRunSchema) })
export type EvalFile = z.infer<typeof EvalFileSchema>
