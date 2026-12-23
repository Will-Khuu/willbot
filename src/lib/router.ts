import { z } from 'zod'

// Picks a model per message for a router employee from the user's pstack
// role table, so one file drives both Claude Code and will-bot.

export const TASK_KINDS = ['trivial', 'everyday', 'investigation', 'feature', 'refactoring', 'bug-fix', 'perf-issue', 'judgment'] as const
export type TaskKind = (typeof TASK_KINDS)[number]
export type Alias = 'haiku' | 'sonnet' | 'opus'

const RANK: Record<Alias, number> = { haiku: 0, sonnet: 1, opus: 2 }
export const MODEL_LABELS: Record<Alias, string> = { haiku: 'Haiku', sonnet: 'Sonnet', opus: 'Opus' }

// These have no role in the table.
const FIXED = { trivial: 'haiku', everyday: 'sonnet' } as const satisfies Partial<Record<TaskKind, Alias>>

const ROLE_OF: Record<Exclude<TaskKind, keyof typeof FIXED>, string> = {
  investigation: 'how explorer',
  feature: 'feature, refactoring',
  refactoring: 'feature, refactoring',
  'bug-fix': 'bug-fix',
  'perf-issue': 'perf-issue',
  judgment: 'judgment and prose',
}

// One of the employee's playbooks. role is the row of the table it names, and
// when says which requests it is for.
export type Playbook = { file: string; when: string; role: string | null }

// role -> model slugs, first slug first.
export type RoleTable = ReadonlyMap<string, readonly string[]>

const SLUG = /^[a-z0-9][a-z0-9.-]*$/
// pstack lets a value name a reasoning effort, as in "opus @xhigh".
const EFFORT = /\s*@[a-z]+$/
const ROLE_LINE = /^\s*(?:[-*]\s+)?([a-z][a-z ,-]*?)\s*:\s*(.+?)\s*$/

export function parseRoleTable(md: string): RoleTable {
  const table = new Map<string, string[]>()
  for (const line of md.split('\n')) {
    const m = ROLE_LINE.exec(line)
    if (!m) continue
    const slugs = m[2]!.split(',').map((s) => s.trim().replace(/^`|`$/g, '').replace(EFFORT, ''))
    if (slugs.every((s) => SLUG.test(s))) table.set(m[1]!, slugs)
  }
  return table
}

// A role lists its models or, since pstack 0.9, names a tier or one model.
const Models = z.union([z.string(), z.array(z.string())]).transform((m) => [m].flat())
const ModelsJson = z.object({
  tiers: z.record(z.string(), Models).default({}),
  roles: z.array(z.object({ role: z.string(), models: Models })),
})

export function parseModelsJson(text: string): RoleTable {
  try {
    const parsed = ModelsJson.safeParse(JSON.parse(text))
    if (!parsed.success) return new Map()
    const { tiers, roles } = parsed.data
    return new Map(roles.map((r) => [r.role, r.models.flatMap((m) => tiers[m] ?? [m]).map((m) => m.replace(EFFORT, ''))]))
  } catch {
    return new Map()
  }
}

export function aliasOf(slug: string): Alias | null {
  if (slug.includes('opus') || slug.includes('fable')) return 'opus'
  if (slug.includes('sonnet')) return 'sonnet'
  if (slug.includes('haiku')) return 'haiku'
  return null
}

export type Resolved = { model: Alias; slug: string | null }

function modelOfRole(role: string, user: RoleTable | null, defaults: RoleTable | null): Resolved | null {
  for (const table of [user, defaults]) {
    const slug = table?.get(role)?.[0]
    const model = slug && aliasOf(slug)
    if (slug && model) return { model, slug }
  }
  return null
}

export function resolveModel(kind: TaskKind, user: RoleTable | null, defaults: RoleTable | null): Resolved {
  if (kind === 'trivial' || kind === 'everyday') return { model: FIXED[kind], slug: null }
  return modelOfRole(ROLE_OF[kind], user, defaults) ?? { model: 'opus', slug: null }
}

// A playbook without a usable row runs like an everyday request.
export function resolvePlaybook({ role }: Playbook, user: RoleTable | null, defaults: RoleTable | null): Resolved {
  return (role && modelOfRole(role, user, defaults)) || resolveModel('everyday', user, defaults)
}

const NO_PLAYBOOK = 'none'

export const classificationSchema = (playbooks: readonly Playbook[]) => ({
  type: 'object',
  properties: {
    ...(playbooks.length && {
      playbook: { type: 'string', enum: [...playbooks.map((p) => p.file), NO_PLAYBOOK], description: 'The playbook the message calls for.' },
    }),
    newTask: { type: 'boolean', description: 'True when the message starts something unrelated to the recent conversation.' },
    kind: { type: 'string', enum: [...TASK_KINDS] },
    // No maxLength: an over-long answer fails the schema, and with maxTurns 1 the
    // classifier has no turn left to retry. parseClassification cuts it to 80.
    reason: { type: 'string', description: 'A few words on what the task is.' },
  },
  required: [...(playbooks.length ? ['playbook'] : []), 'newTask', 'kind', 'reason'],
  additionalProperties: false,
})

const Classification = z.object({
  playbook: z.string().default(NO_PLAYBOOK),
  newTask: z.boolean(),
  kind: z.enum(TASK_KINDS),
  reason: z.string(),
})
export type Classification = { playbook: string | null; newTask: boolean; kind: TaskKind; reason: string }

export function parseClassification(value: unknown): Classification | null {
  const parsed = Classification.safeParse(value)
  if (!parsed.success) return null
  const { playbook, newTask, kind, reason } = parsed.data
  return { playbook: playbook === NO_PLAYBOOK ? null : playbook, newTask, kind, reason: oneLine(reason, 80) }
}

const KIND_HINTS: Record<TaskKind, string> = {
  trivial: 'a greeting, a quick factual answer, or a tiny edit that needs no investigation',
  everyday: 'any ordinary request: draft or edit a message, summarize a file, look something up, plan something small, do a chore',
  investigation: 'a read-only question about how code or a system works, or why it was built that way',
  feature: 'new or changed behavior in software',
  refactoring: 'a behavior-preserving change to structure (rename, extract, move, dedupe)',
  'bug-fix': 'a defect to reproduce, root-cause and fix',
  'perf-issue': 'slowness to measure and improve',
  judgment: 'a hard decision or tradeoff with real consequences, or a critical review of important work',
}

// The start of a long paste says what the task is; the rest only slows the classifier.
const CLASSIFY_MESSAGE_MAX = 4000

// doing is the playbook the current task runs on.
export function classifierPrompt(context: string, message: string, playbooks: readonly Playbook[] = [], doing: string | null = null): string {
  const shown = message.length > CLASSIFY_MESSAGE_MAX ? `${message.slice(0, CLASSIFY_MESSAGE_MAX)}\n[…cut]` : message
  return [
    'Classify the task in the new message to an assistant. Kinds:',
    ...TASK_KINDS.map((k) => `- ${k}: ${KIND_HINTS[k]}`),
    'When unsure, pick everyday. Pick a more demanding kind only when the message clearly calls for it.',
    '',
    ...(playbooks.length
      ? [
          'The assistant has these playbooks, each for the requests described:',
          ...playbooks.map((p) => `- ${p.file}: ${p.when}`),
          `Pick the one the message calls for, or "${NO_PLAYBOOK}" when none clearly fits.`,
          ...(doing ? [`The current task runs on ${doing}. A message that continues that task keeps it.`] : []),
          '',
        ]
      : []),
    'newTask is false when the message answers, corrects, continues or asks about the recent conversation.',
    '',
    'Recent conversation:',
    context || '(none)',
    '',
    'New message:',
    shown,
  ].join('\n')
}

const NEW_TASK_GAP_MS = 30 * 60 * 1000

// A message starts a new task when the session has no earlier user message
// or the last one is over 30 minutes old.
export function isNewTask(lastUserAt: string | null, now: number): boolean {
  return lastUserAt === null || now - Date.parse(lastUserAt) > NEW_TASK_GAP_MS
}

export type RouteChoice =
  | { by: 'pick'; model: Alias }
  | { by: 'router'; classification: Classification; resolved: Resolved }
  | { by: 'unavailable' }

export type Route = { taskKind: TaskKind | null; playbook: string | null; model: Alias; reason: string; changed: boolean }

// current is the model the employee's task runs on now, null when unknown.
export function decideRoute(current: Alias | null, choice: RouteChoice, newTask: boolean): Route {
  if (choice.by === 'pick') {
    return { taskKind: null, playbook: null, model: choice.model, reason: 'You picked this model', changed: choice.model !== current }
  }
  if (choice.by === 'unavailable') {
    const model = current ?? 'opus'
    return { taskKind: null, playbook: null, model, reason: `Router unavailable, kept ${MODEL_LABELS[model]}`, changed: model !== current }
  }
  const { classification, resolved } = choice
  const proposed = resolved.model
  if (current && RANK[proposed] < RANK[current] && !newTask) {
    return { taskKind: classification.kind, playbook: classification.playbook, model: current, reason: 'mid-task, no downgrade', changed: false }
  }
  const fable = resolved.slug?.includes('fable')
    ? `; ${classification.playbook ?? classification.kind} → Fable in your table, using Opus (Fable needs credits)`
    : ''
  return { taskKind: classification.kind, playbook: classification.playbook, model: proposed, reason: classification.reason + fable, changed: proposed !== current }
}

function oneLine(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

const InstalledPlugins = z.object({
  plugins: z.record(z.string(), z.array(z.object({ installPath: z.string() }))),
})
const Settings = z.object({ enabledPlugins: z.record(z.string(), z.unknown()).optional() })

export type ReadFile = (file: string) => string | null

function pstackModelsJson(read: ReadFile, claudeDir: string): string | null {
  try {
    const installed = InstalledPlugins.parse(JSON.parse(read(`${claudeDir}/plugins/installed_plugins.json`) ?? ''))
    const settings = Settings.safeParse(JSON.parse(read(`${claudeDir}/settings.json`) ?? '{}'))
    const enabled = (settings.success && settings.data.enabledPlugins) || {}
    const keys = Object.keys(installed.plugins).filter((k) => k.startsWith('pstack@'))
    const key = keys.find((k) => enabled[k] === true) ?? keys[0]
    const install = key ? installed.plugins[key]?.[0] : undefined
    return install ? read(`${install.installPath}/models.json`) : null
  } catch {
    return null
  }
}

// The reader is passed in so this module stays free of node imports: the UI imports it too.
export function loadRoleTables(read: ReadFile, claudeDir: string): { user: RoleTable | null; defaults: RoleTable | null } {
  const md = read(`${claudeDir}/pstack-models.md`)
  const json = pstackModelsJson(read, claudeDir)
  return { user: md === null ? null : parseRoleTable(md), defaults: json === null ? null : parseModelsJson(json) }
}
