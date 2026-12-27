import { z } from 'zod'

// A workflow as data: what is done (nodes), and what comes next (arrows). Code
// follows the arrows; a model only ever does the work inside a node. Pure, so a
// workflow can be checked before anything starts.

export const WHENS = [
  // How a draft ended.
  'drafted', 'missing', 'unchanged',
  // How a check or a review ended. unreviewed: it passed, and the task has no reviewer.
  'passed', 'unreviewed', 'failed', 'invalid', 'stuck', 'drafts_used_up',
  // What the user decided. Cancelling always ends the run, so no arrow is needed.
  'revise', 'accept',
  // How another task ended, and how all branches did.
  'succeeded', 'all_succeeded', 'any_failed',
  // The node broke for a technical reason as often as it may.
  'error',
] as const
export type When = (typeof WHENS)[number]

const id = z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/, 'should be a short lowercase name, such as "review"')
const ids = z.union([id.transform((x) => [x]), z.array(id).min(1).max(5)])

// The first arrow whose condition holds is taken. Several targets start side by
// side. atMost limits a loop: how often it may be taken until the user steps in,
// or "drafts" for as many drafts as the task may have. A node that goes straight
// back to itself counts from its last other outcome.
const ArrowSchema = z.strictObject({
  when: z.enum(WHENS).optional(),
  to: ids,
  atMost: z.union([z.literal('drafts'), z.number().int().min(1).max(10)]).optional(),
})
export type Arrow = z.infer<typeof ArrowSchema>
const next = z.union([id.transform((to): Arrow[] => [{ to: [to] }]), z.array(ArrowSchema).min(1)])

const tries = z.number().int().min(1).max(5)
export const NodeSchema = z.discriminatedUnion('type', [
  // The employee writes the deliverable.
  z.strictObject({ type: z.literal('draft'), tries: tries.default(3), next }),
  // A separate document, made as a task of its own. employee is a marketplace or employee id; left out, the same employee does it.
  z.strictObject({
    type: z.literal('task'),
    employee: z.string().optional(),
    goal: z.string().trim().min(1).max(500),
    details: z.string().max(5000).default(''),
    deliverable: z.string(),
    playbook: z.string().nullish(),
    // Earlier tasks whose files this one gets as sources.
    uses: z.array(id).default([]),
    // How often it may be started before it counts as failed.
    tries: tries.default(1),
    next,
  }),
  // Done by will-bot's own code: check the document's limits, or join the files of earlier tasks into the deliverable.
  z.strictObject({ type: z.literal('check'), tries: tries.default(3), next }),
  z.strictObject({ type: z.literal('combine'), parts: z.array(id).min(1).max(10), tries: tries.default(3), next }),
  z.strictObject({ type: z.literal('review'), tries: tries.default(3), next }),
  z.strictObject({ type: z.literal('human'), ask: z.string().trim().min(1).max(500).optional(), next }),
  // Goes on once every branch is here.
  z.strictObject({ type: z.literal('join'), next }),
  z.strictObject({ type: z.literal('end'), status: z.enum(['succeeded', 'failed']) }),
])
export type GraphNode = z.infer<typeof NodeSchema>
export const WorkflowSchema = z.strictObject({ start: ids, nodes: z.record(id, NodeSchema) })
export type Workflow = z.infer<typeof WorkflowSchema>

// Every way a node can end, and the finer conditions its arrows may also use.
const ENDINGS: Record<Exclude<GraphNode['type'], 'end'>, { all: readonly When[]; also: readonly When[] }> = {
  draft: { all: ['drafted', 'missing'], also: ['unchanged', 'error'] },
  task: { all: ['succeeded', 'failed'], also: [] },
  check: { all: ['passed', 'failed'], also: ['unreviewed', 'stuck', 'drafts_used_up', 'error'] },
  combine: { all: ['drafted'], also: ['error'] },
  review: { all: ['passed', 'failed', 'invalid'], also: ['stuck', 'drafts_used_up', 'error'] },
  human: { all: ['revise', 'accept'], also: [] },
  join: { all: ['all_succeeded', 'any_failed'], also: [] },
}

export const arrowsOf = (node: GraphNode): Arrow[] => (node.type === 'end' ? [] : node.next)
const targets = (node: GraphNode) => arrowsOf(node).flatMap((a) => a.to)
// The deliverable is a plain text file, never a path.
export const DELIVERABLE = /^[a-z0-9][a-z0-9._ -]{0,79}\.(md|txt)$/i

const makesDocument = (node: GraphNode) => node.type === 'draft' || node.type === 'combine'

// Everything reachable from some nodes, not going past a node that stops it.
function reach(w: Workflow, from: readonly string[], stop: (node: GraphNode) => boolean = () => false): Set<string> {
  const seen = new Set<string>()
  const todo = [...from]
  for (let at = todo.pop(); at !== undefined; at = todo.pop()) {
    if (seen.has(at)) continue
    seen.add(at)
    if (!stop(w.nodes[at]!)) todo.push(...targets(w.nodes[at]!))
  }
  return seen
}

type Branches = { problems: string[]; branchOf: Map<string, string> }

// Each parallel branch is a chain of tasks that ends at one join. The document,
// the user and the end belong to the whole run, so they can't be inside one.
function branches(w: Workflow, names: readonly string[]): Branches {
  const problems: string[] = []
  const branchOf = new Map<string, string>()
  const waitsFor = new Map<string, string>()
  const forks = [w.start, ...names.flatMap((n) => arrowsOf(w.nodes[n]!).map((a) => a.to))].filter((to) => to.length > 1)
  for (const fork of forks) {
    const joins = new Set<string>()
    if (new Set(fork).size !== fork.length) problems.push(`${fork.join(', ')} names a branch twice.`)
    for (const root of fork) {
      for (const n of reach(w, [root], (node) => node.type !== 'task')) {
        const { type } = w.nodes[n]!
        if (type === 'join' && n !== root) joins.add(n)
        else if (type !== 'task') problems.push(`"${n}" is in a parallel branch. Only tasks can be, until the branches join.`)
        else if ((branchOf.get(n) ?? root) !== root) problems.push(`"${n}" is in two branches at once.`)
        else {
          branchOf.set(n, root)
          if (arrowsOf(w.nodes[n]!).some((a) => a.to.length > 1)) problems.push(`"${n}" splits again inside a branch.`)
        }
      }
    }
    const [join] = joins
    if (joins.size !== 1) problems.push(`The branches ${fork.join(', ')} must meet in one join.`)
    else {
      const all = [...fork].sort().join(', ')
      if ((waitsFor.get(join!) ?? all) !== all) problems.push(`The join "${join}" must wait for the same branches every time.`)
      waitsFor.set(join!, all)
    }
  }
  if (w.start.length === 1 && w.nodes[w.start[0]!]!.type === 'join') problems.push(`It can't start at the join "${w.start[0]}".`)
  if (w.start.length === 1 && branchOf.has(w.start[0]!)) problems.push(`It starts in the middle of a branch, at "${w.start[0]}".`)
  for (const n of names) {
    for (const to of targets(w.nodes[n]!)) if (w.nodes[to]!.type === 'join' && !branchOf.has(n)) problems.push(`"${n}" goes to the join "${to}" but is in no branch.`)
    if (branchOf.has(n)) continue
    for (const { to } of arrowsOf(w.nodes[n]!)) if (to.length === 1 && branchOf.has(to[0]!)) problems.push(`"${n}" goes into the middle of a branch, to "${to[0]}".`)
  }
  return { problems, branchOf }
}

// The nodes that have always run before each node. Paths that meet share only
// what each of them passed; a join has all that its branches passed.
function alwaysBefore(w: Workflow, names: readonly string[], branchOf: ReadonlyMap<string, string>): Map<string, Set<string>> {
  const shared = (sets: Set<string>[]) => names.filter((x) => sets.length > 0 && sets.every((s) => s.has(x)))
  const before = new Map(names.map((n) => [n, new Set(w.start.includes(n) ? [] : names)]))
  for (let changed = true; changed;) {
    changed = false
    for (const n of names) {
      if (w.start.includes(n)) continue
      const from = names.filter((p) => targets(w.nodes[p]!).includes(n))
      const passed = (ps: string[]) => shared(ps.map((p) => new Set([...before.get(p)!, p])))
      const all = w.nodes[n]!.type === 'join'
        ? new Set([...new Set(from.map((p) => branchOf.get(p)))].flatMap((root) => passed(from.filter((p) => branchOf.get(p) === root))))
        : new Set(passed(from))
      if (all.size !== before.get(n)!.size) {
        before.set(n, all)
        changed = true
      }
    }
  }
  return before
}

// A loop that could go round for ever, or null. A person decides each time a run
// passes them, so a loop through the user can't run away.
function endless(w: Workflow, names: readonly string[]): string | null {
  const find = (skipArrow: (arrow: Arrow, from: GraphNode) => boolean): string | null => {
    const done = new Set<string>()
    const walk = (at: string, path: string[]): string | null => {
      if (path.includes(at)) return [...path.slice(path.indexOf(at)), at].join(' -> ')
      const node = w.nodes[at]!
      if (done.has(at) || node.type === 'human') return null
      for (const arrow of arrowsOf(node)) {
        if (skipArrow(arrow, node)) continue
        for (const to of arrow.to) {
          const loop = walk(to, [...path, at])
          if (loop) return loop
        }
      }
      done.add(at)
      return null
    }
    for (const n of names) {
      const loop = walk(n, [])
      if (loop) return loop
    }
    return null
  }
  // A limit on drafts stops only a loop that writes one, and a draft that broke wrote none.
  return find((arrow) => arrow.atMost !== undefined)
    ?? find((arrow, from) => typeof arrow.atMost === 'number' || (makesDocument(from) && arrow.when !== 'error'))
}

const PROOF: readonly (When | undefined)[] = ['passed', 'unreviewed', 'accept']

// What is wrong with a workflow, in words its author can act on. Empty means it
// can only end, whatever its nodes come up with.
export function workflowProblems(w: Workflow): string[] {
  const names = Object.keys(w.nodes)
  const needs = (node: GraphNode) => (node.type === 'task' ? node.uses : node.type === 'combine' ? node.parts : [])
  const gone = w.start.filter((n) => !w.nodes[n]).map((n) => `It starts at "${n}", which does not exist.`)
  for (const n of names) {
    for (const to of targets(w.nodes[n]!)) if (!w.nodes[to]) gone.push(`"${n}" goes to "${to}", which does not exist.`)
    for (const other of needs(w.nodes[n]!)) if (w.nodes[other]?.type !== 'task') gone.push(`"${n}" needs the file of "${other}", which is not a task.`)
  }
  // Everything below walks the arrows, so they must lead somewhere.
  if (gone.length) return gone

  const problems: string[] = []
  const used = reach(w, w.start)
  for (const n of names) if (!used.has(n)) problems.push(`Nothing leads to "${n}".`)
  for (const n of names) if (![...reach(w, [n])].some((x) => w.nodes[x]!.type === 'end')) problems.push(`From "${n}" there is no way to an end.`)

  for (const n of names) {
    const node = w.nodes[n]!
    if (node.type === 'end') continue
    const { all, also } = ENDINGS[node.type]
    for (const { when, to } of node.next) {
      if (when && !all.includes(when) && !also.includes(when)) problems.push(`"${n}" can never be "${when}".`)
      for (const end of to) {
        const target = w.nodes[end]!
        if (target.type === 'end' && target.status === 'succeeded' && !PROOF.includes(when)) problems.push(`"${n}" goes to "${end}" without proof. Only work that passed a check or a review, or that the user accepted, has succeeded.`)
      }
    }
    const open = all.filter((e) => !node.next.some((a) => a.atMost === undefined && (a.when === undefined || a.when === e)))
    if (open.length) problems.push(`"${n}" has nowhere to go when it is ${open.map((e) => `"${e}"`).join(' or ')}${node.next.some((a) => a.atMost !== undefined) ? ' and its limit is used up' : ''}.`)
    if (node.type !== 'task') continue
    if (!DELIVERABLE.test(node.deliverable)) problems.push(`"${n}" needs a deliverable such as "report.md".`)
    // Left to choose, it could pick the playbook this workflow belongs to.
    if (!node.employee && node.playbook === undefined) problems.push(`"${n}" stays with the same employee, so it needs a playbook, or null for none.`)
  }

  const loop = endless(w, names)
  if (loop) problems.push(`This loop has no limit: ${loop}. Give one of its arrows "atMost". The limit "drafts" works only when every round makes a new draft, which a step that breaks does not.`)

  for (const n of reach(w, w.start, makesDocument)) {
    const { type } = w.nodes[n]!
    if (type === 'check' || type === 'review') problems.push(`"${n}" can be reached before there is a document.`)
  }
  const { problems: split, branchOf } = branches(w, names)
  problems.push(...split)
  if (problems.length) return [...new Set(problems)]

  const before = alwaysBefore(w, names, branchOf)
  return names.flatMap((n) => needs(w.nodes[n]!).filter((other) => !before.get(n)!.has(other)).map((other) => `"${n}" needs the file of "${other}", which may not have run yet.`))
}

export function parseWorkflow(json: string): { ok: true; workflow: Workflow } | { ok: false; problems: string[] } {
  let raw: unknown
  try {
    raw = JSON.parse(json)
  } catch (e) {
    return { ok: false, problems: [`It isn't valid JSON: ${(e as Error).message}`] }
  }
  const parsed = WorkflowSchema.safeParse(raw)
  if (!parsed.success) return { ok: false, problems: parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.') || 'The file'}: ${i.message}`) }
  const problems = workflowProblems(parsed.data)
  return problems.length ? { ok: false, problems } : { ok: true, workflow: parsed.data }
}

// What a task follows when its playbook names no workflow: write, check, review,
// and revise until it passes or the user is needed.
export const STANDARD: Workflow = WorkflowSchema.parse({
  start: 'draft',
  nodes: {
    draft: { type: 'draft', next: [{ when: 'missing', to: 'human' }, { when: 'unchanged', to: 'human' }, { to: 'check' }] },
    check: {
      type: 'check',
      next: [
        { when: 'unreviewed', to: 'done' }, { when: 'passed', to: 'review' },
        { when: 'drafts_used_up', to: 'human' }, { when: 'stuck', to: 'human' }, { when: 'failed', to: 'draft', atMost: 'drafts' }, { to: 'human' },
      ],
    },
    review: {
      type: 'review',
      next: [
        { when: 'passed', to: 'done' }, { when: 'invalid', to: 'review', atMost: 1 }, { when: 'invalid', to: 'human' },
        { when: 'drafts_used_up', to: 'human' }, { when: 'stuck', to: 'human' }, { when: 'failed', to: 'draft', atMost: 'drafts' }, { to: 'human' },
      ],
    },
    human: { type: 'human', next: [{ when: 'accept', to: 'done' }, { to: 'draft' }] },
    done: { type: 'end', status: 'succeeded' },
  },
})

export const workflowOf = (run: { workflow?: Workflow | null }): Workflow => run.workflow ?? STANDARD

// Doing a past task again starts from the employee's own draft, so it needs one.
export const hasDraft = (w: Workflow | null) => Object.values((w ?? STANDARD).nodes).some((n) => n.type === 'draft')
