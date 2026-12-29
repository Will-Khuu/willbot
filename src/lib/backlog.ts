import { MAX_SCORE, type Finding, type ReportRequest, type Verdict } from './runs'

// The work order backlog report. Code decides whether an export may be used and
// writes every number, table and order ID. A model may only put the follow-ups in
// order and add a short note to each. Pure: text in, text out.

export type Text = { name: string; text: string }

type Stage = 'Ready' | 'Blocked' | 'In progress' | 'Planning' | 'Closed'
const OPEN: readonly Stage[] = ['Ready', 'Blocked', 'In progress', 'Planning']
const FIELDS = ['id', 'asset', 'work', 'crew', 'priority', 'stage', 'blocker', 'opened', 'due', 'hours'] as const
type Field = (typeof FIELDS)[number]

// How one approved pull is read. Its export may hold any other columns; they are
// ignored. A real pull gets its own entry once AMS has confirmed what each column
// and code means. Raise the version whenever anything in an entry changes.
type Mapping = {
  pull: string
  environment: string
  site: string
  version: string
  // Set for made-up data, which the report then says at the top.
  synthetic: boolean
  columns: Record<Field, string>
  stages: Readonly<Record<string, Stage>>
  priorities: readonly string[]
}

const MAPPINGS: readonly Mapping[] = [{
  pull: 'MOCK_WORK_ORDERS',
  environment: 'synthetic',
  site: 'North Mill',
  version: 'demo-1',
  synthetic: true,
  columns: { id: 'id', asset: 'asset', work: 'work', crew: 'crew', priority: 'priority', stage: 'stage', blocker: 'blocker', opened: 'opened', due: 'due', hours: 'remaining_hours' },
  stages: { Ready: 'Ready', Blocked: 'Blocked', 'In progress': 'In progress', Planning: 'Planning', Completed: 'Closed', Cancelled: 'Closed' },
  priorities: ['P1', 'P2', 'P3'],
}]

type Asked = Omit<ReportRequest, 'kind' | 'rules'>
const mappingFor = (r: Asked) => MAPPINGS.find((m) => m.pull === r.pull && m.environment === r.environment && m.site === r.site)
export const rulesFor = (r: Asked): string | null => mappingFor(r)?.version ?? null

const DAY = 86_400_000
// Milliseconds at midnight UTC, or null when it is no real date.
function dayOf(iso: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null
  const at = Date.parse(`${iso}T00:00:00Z`)
  return Number.isNaN(at) || new Date(at).toISOString().slice(0, 10) !== iso ? null : at
}
export const isDate = (iso: string) => dayOf(iso) !== null

// Rows of a CSV with quoted commas, quotes and line breaks. Null when it is malformed.
export function parseCsv(csv: string): string[][] | null {
  const text = csv.replace(/^\uFEFF/, '')
  const rows: string[][] = []
  let row: string[] = []
  let at = 0
  while (at < text.length) {
    let cell = ''
    if (text[at] === '"') {
      for (at++; ; at++) {
        if (at >= text.length) return null
        if (text[at] !== '"') cell += text[at]
        else if (text[at + 1] === '"') cell += text[at++]
        else break
      }
      at++
      if (at < text.length && !',\r\n'.includes(text[at]!)) return null
    } else {
      while (at < text.length && !',\r\n'.includes(text[at]!)) cell += text[at++]
      if (cell.includes('"')) return null
    }
    row.push(cell)
    if (text[at] === ',') {
      at++
      if (at === text.length) row.push('')
      else continue
    } else if (text[at] === '\r' && text[at + 1] === '\n') at += 2
    else at++
    rows.push(row)
    row = []
  }
  return rows
}

type Order = {
  record: number
  id: string
  asset: string
  work: string
  crew: string
  priority: string
  stage: Stage
  blocker: string
  opened: string
  due: string
  age: number
  // Days past the due date. Negative: still to come. Null: no due date.
  late: number | null
  // In hundredths, so sums are exact. Null when the export gives none.
  hours: number | null
}
export type Backlog = {
  request: ReportRequest
  synthetic: boolean
  pulled: string
  csv: string
  records: number
  closed: string[]
  open: Order[]
}
export type Loaded = { ok: true; backlog: Backlog } | { ok: false; reasons: string[] }

const COMPLETE = 'matches the expected count'
const hold = (...reasons: string[]): Loaded => ({ ok: false, reasons })
const show = (text: string) => JSON.stringify(text.length > 60 ? `${text.slice(0, 59)}…` : text)

// Decides whether an export may be used, and reads it. The guide comes first: a
// CSV can have the right number of rows and still be incomplete.
export function loadBacklog(request: ReportRequest, files: readonly Text[]): Loaded {
  const mapping = mappingFor(request)
  if (!mapping) return hold(`will-bot has no confirmed rules for the pull ${show(request.pull)} at ${show(request.site)} in ${show(request.environment)}. AMS must confirm what its columns and codes mean first.`)
  if (mapping.version !== request.rules) return hold(`The rules for this report changed from ${request.rules} to ${mapping.version} since the task started. Start a new task.`)
  const guides = files.filter((f) => f.name.endsWith('_guide.md'))
  const tables = files.filter((f) => f.name.endsWith('.csv'))
  if (guides.length !== 1 || tables.length !== 1 || files.length !== 2) {
    return hold(`It needs exactly one export: its CSV and the matching _guide.md. It got ${tables.length} CSV and ${guides.length} guide files${files.length > guides.length + tables.length ? ', and others' : ''}.`)
  }
  const [guide, table] = [guides[0]!, tables[0]!]
  const read = readGuide(guide, table, request)
  if ('reasons' in read) return hold(...read.reasons)
  const rows = parseCsv(table.text)
  if (!rows?.length) return hold(`${table.name} is not a readable CSV file.`)
  return readRows(rows, read, table.name, mapping, request)
}

type Guide = { pulled: string; rows: number; columns: string[] }

function readGuide(guide: Text, table: Text, request: ReportRequest): Guide | { reasons: string[] } {
  const lines = guide.text.split(/\r?\n/)
  const at = lines.findIndex((l) => l.startsWith('| Column |'))
  const head = at < 0 ? lines : lines.slice(0, at)
  const reasons: string[] = []
  const value = (key: string): string => {
    const found = head.filter((l) => l.startsWith(`- ${key}: `)).map((l) => l.slice(key.length + 4).trim())
    if (found.length !== 1) reasons.push(`The guide ${found.length ? 'has more than one' : 'has no'} "${key}" line.`)
    return found.length === 1 ? found[0]! : ''
  }
  const [file, pulled, environment, count, completeness] = [value('Data file'), value('Pulled'), value('Environment'), value('Rows'), value('Completeness')]
  if (at < 0) reasons.push('The guide has no list of columns.')
  if (reasons.length) return { reasons }

  if (completeness !== COMPLETE) {
    reasons.push(`The export is not proven complete. Its guide says: ${completeness.replace(/\.$/, '')}. Pull it again with every record and check it against the count JDE shows for the same filters.`)
  }
  const stem = table.name.slice(0, -'.csv'.length)
  if (file !== `\`${table.name}\`` || guide.name !== `${stem}_guide.md`) reasons.push('The guide belongs to a different CSV file.')
  if (head[0]?.trim() !== `# ${request.pull}`) reasons.push(`The guide is not for the pull ${show(request.pull)}.`)
  if (environment !== request.environment) reasons.push(`The export comes from the environment ${show(environment)}, not ${show(request.environment)}.`)
  const stamp = stem.startsWith(`${request.pull}_`) ? /^(\d{4})(\d\d)(\d\d)_(\d\d)(\d\d)\d\d(_\d+)?$/.exec(stem.slice(request.pull.length + 1)) : null
  if (stamp?.[7]) reasons.push('The pull made several files. Nobody has confirmed how they fit together.')
  else if (!stamp || pulled !== `${stamp[1]}-${stamp[2]}-${stamp[3]} ${stamp[4]}:${stamp[5]} (local time)`) reasons.push('The pull time in the guide does not match the name of the CSV file.')
  if (!/^\d+$/.test(count)) reasons.push('The row count in the guide is not a number.')
  if (reasons.length) return { reasons }
  const columns = lines.slice(at + 2).filter((l) => l.startsWith('| ')).map((l) => l.slice(2).split(/(?<!\\) \| /)[0]!.replaceAll('\\|', '|'))
  return { pulled, rows: Number(count), columns }
}

function readRows(rows: string[][], guide: Guide, csv: string, mapping: Mapping, request: ReportRequest): Loaded {
  const [header, ...records] = rows as [string[], ...string[][]]
  const reasons: string[] = []
  if (records.length !== guide.rows) reasons.push(`The guide counts ${guide.rows} rows, but the CSV has ${records.length}.`)
  if (header.length !== guide.columns.length || header.some((c, i) => c.trim() !== guide.columns[i]!.trim())) reasons.push('The columns in the guide and the CSV differ.')
  const uneven = records.flatMap((r, i) => (r.length === header.length ? [] : [i + 1]))
  if (uneven.length) reasons.push(`These records have too many or too few values: ${list(uneven)}.`)
  for (const f of FIELDS) {
    const n = header.filter((c) => c.trim() === mapping.columns[f]).length
    if (n !== 1) reasons.push(`The column ${show(mapping.columns[f])} ${n ? 'is there more than once' : 'is missing'}.`)
  }
  if (reasons.length) return hold(...reasons)

  const place = new Map(FIELDS.map((f) => [f, header.findIndex((c) => c.trim() === mapping.columns[f])]))
  const cutoff = dayOf(request.cutoff)!
  const seen = new Map<string, number>()
  const closed: string[] = []
  const open: Order[] = []
  for (const [i, values] of records.entries()) {
    const v = (f: Field) => values[place.get(f)!]!.replace(/\s+/g, ' ').trim()
    const record = i + 1
    const id = v('id')
    const about = id ? `WO ${id} (record ${record})` : `Record ${record}`
    if (!/^[\w-]+$/.test(id)) {
      reasons.push(`${about} has no usable order number.`)
      continue
    }
    if (seen.has(id)) reasons.push(`WO ${id} is there more than once, in records ${seen.get(id)} and ${record}.`)
    seen.set(id, record)
    const stage = Object.hasOwn(mapping.stages, v('stage')) ? mapping.stages[v('stage')]! : null
    if (!stage) reasons.push(`${about} has the unknown status ${show(v('stage'))}.`)
    if (stage === 'Closed') closed.push(id)
    if (!stage || stage === 'Closed') continue

    if (stage === 'Blocked' && !v('blocker')) reasons.push(`${about} is blocked, but gives no reason.`)
    if (stage !== 'Blocked' && v('blocker')) reasons.push(`${about} is ${stage.toLowerCase()}, but also has the hold reason ${show(v('blocker'))}.`)
    if (!mapping.priorities.includes(v('priority'))) reasons.push(`${about} has the unknown priority ${show(v('priority'))}.`)
    if (!v('crew')) reasons.push(`${about} has no crew.`)
    const opened = dayOf(v('opened'))
    if (opened === null) reasons.push(`${about} has no valid opening date: ${show(v('opened'))}.`)
    else if (opened > cutoff) reasons.push(`${about} was opened after the cutoff.`)
    const due = v('due') ? dayOf(v('due')) : null
    if (v('due') && due === null) reasons.push(`${about} has an invalid due date: ${show(v('due'))}.`)
    if (v('hours') && !/^\d+(\.\d{1,2})?$/.test(v('hours'))) reasons.push(`${about} has invalid remaining hours: ${show(v('hours'))}.`)
    open.push({
      record, id, stage, asset: v('asset'), work: v('work'), crew: v('crew'), priority: v('priority'), blocker: v('blocker'), opened: v('opened'), due: v('due'),
      age: (cutoff - (opened ?? cutoff)) / DAY, late: due === null ? null : (cutoff - due) / DAY, hours: v('hours') ? Math.round(Number(v('hours')) * 100) : null,
    })
  }
  if (reasons.length) return hold(...reasons.slice(0, 10), ...(reasons.length > 10 ? [`${reasons.length - 10} more problems like these.`] : []))
  open.sort((a, b) => (b.late ?? -Infinity) - (a.late ?? -Infinity) || byId(a.id, b.id))
  return { ok: true, backlog: { request, synthetic: mapping.synthetic, pulled: guide.pulled, csv, records: records.length, closed: closed.sort(byId), open } }
}

const byId = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true }) || (a < b ? -1 : 1)
const list = (items: readonly (string | number)[], max = 10) => (items.length > max ? `${items.slice(0, max).join(', ')} and ${items.length - max} more` : items.join(', '))

export const isOverdue = (o: Order) => o.late !== null && o.late > 0
const isStage = (stage: Stage) => (o: Order) => o.stage === stage

export function totalsOf(orders: readonly Order[]): { count: number; hours: number; unknown: string[] } {
  return { count: orders.length, hours: orders.reduce((sum, o) => sum + (o.hours ?? 0), 0) / 100, unknown: orders.flatMap((o) => (o.hours === null ? [o.id] : [])) }
}

function hoursCell(orders: readonly Order[]): string {
  const { hours, unknown } = totalsOf(orders)
  return unknown.length ? `Unknown. ${hours} known, none given for ${unknown.join(', ')}` : String(hours)
}
function hoursWords(orders: readonly Order[]): string {
  const { hours, unknown } = totalsOf(orders)
  return unknown.length ? `${hours} known remaining labor hours, with none given for ${unknown.map(ref).join(', ')}` : `${hours} remaining labor ${hours === 1 ? 'hour' : 'hours'}`
}

// Text from the export goes in a table cell or a sentence, never as markup.
const plain = (text: string) => text.replaceAll('&', '&amp;').replace(/[\\`*_[\]<>|~#]/g, '\\$&')
const ref = (id: string) => plain(id)

// The one thing the evidence supports doing about an order.
function actionOf(o: Order): string {
  if (o.late === null) return 'Ask for a due date.'
  switch (o.stage) {
    case 'Ready': return `Review for scheduling with ${plain(o.crew)}.`
    case 'Blocked': return `Follow up on the hold: ${plain(o.blocker)}.`
    case 'In progress': return `Confirm progress with ${plain(o.crew)}.`
    default: return `Finish planning with ${plain(o.crew)}.`
  }
}
const lineOf = (o: Order) => `- **WO ${ref(o.id)}**: ${actionOf(o)}`

const MAX_FOLLOW_UPS = 15
const NOTHING = 'No open order is overdue or missing a due date.'

// Overdue orders that can be scheduled first, then the ones to clear up.
function followUps(open: readonly Order[]): { shown: Order[]; more: number } {
  const all = [...OPEN.flatMap((s) => open.filter((o) => isOverdue(o) && o.stage === s)), ...open.filter((o) => o.late === null)]
  return { shown: all.slice(0, MAX_FOLLOW_UPS), more: Math.max(0, all.length - MAX_FOLLOW_UPS) }
}

const HEAD = '## Follow-ups'
const TAIL = '## Totals'
const table = (head: string, align: string, rows: string[]) => [head, align, ...rows]

// Where the numbers come from, for the end of the report.
const sourceOf = ({ request, pulled, csv, records, closed }: Backlog): [string, string][] => [
  ['Site', request.site],
  ['Cutoff', request.cutoff],
  ['Pull', `${request.pull}, from the environment ${request.environment}`],
  ['Pulled', pulled],
  ['File', csv],
  ['Completeness', `${COMPLETE}, ${records} records`],
  ['Left out', closed.length ? `${closed.length} completed or cancelled (${closed.join(', ')})` : 'none'],
  ['Rules', request.rules],
]
const RULES = [
  'Overdue means the due date is before the cutoff. Age is calendar days since the order was opened.',
  'Ready means the order may be scheduled. This export does not show crew availability.',
  'These groups overlap, so never add them together. Hours measure the work left. They do not show whether a crew has time.',
]

const GROUPS: readonly [string, (o: Order) => boolean][] = [
  ['Outstanding', () => true],
  ['Overdue', isOverdue],
  ['Due today', (o) => o.late === 0],
  ['Due later', (o) => o.late !== null && o.late < 0],
  ['Missing due date', (o) => o.late === null],
  ...OPEN.map((s): [string, (o: Order) => boolean] => [`Overdue and ${s.toLowerCase()}`, (o) => isOverdue(o) && o.stage === s]),
]
// The same orders again, seen three other ways.
const viewsOf = (open: readonly Order[]): [string, (o: Order) => boolean][] => [
  ...OPEN.map((s): [string, (o: Order) => boolean] => [`Stage: ${s}`, isStage(s)]),
  ...[...new Set(open.map((o) => o.crew))].sort().map((c): [string, (o: Order) => boolean] => [`Crew: ${c}`, (o) => o.crew === c]),
  ...([[0, 7], [8, 30], [31, 60], [61, Infinity]] as const).map(([from, to]): [string, (o: Order) => boolean] => [`Age: ${to === Infinity ? `${from} days or more` : `${from} to ${to} days`}`, (o) => o.age >= from && o.age <= to]),
]

function leadOf(open: readonly Order[]): [string, string] {
  const overdue = open.filter(isOverdue)
  const ready = overdue.filter(isStage('Ready'))
  const rest = OPEN.slice(1).flatMap((s) => {
    const n = overdue.filter(isStage(s)).length
    return n ? [`${n} ${s === 'In progress' || s === 'Planning' ? `in ${s === 'Planning' ? 'planning' : 'progress'}` : 'blocked'}`] : []
  })
  return overdue.length === 0
    ? ['No open order is overdue.', `${open.length} ${open.length === 1 ? 'is' : 'are'} open.`]
    : [`Of ${overdue.length} overdue ${overdue.length === 1 ? 'order' : 'orders'}, ${ready.length} ${ready.length === 1 ? 'is' : 'are'} ready for scheduling${ready.length ? `: ${hoursWords(ready)}` : ''}.`, rest.length ? `The others: ${rest.join(', ')}.` : '']
}

// The parts of the report that code owns, before and after the follow-ups.
function frame(backlog: Backlog): [string, string] {
  const { request, synthetic, open } = backlog
  const [lead, others] = leadOf(open)
  const { more } = followUps(open)
  const group = ([name, is]: [string, (o: Order) => boolean]) => {
    const orders = open.filter(is)
    return `| ${plain(name)} | ${orders.length} | ${plain(hoursCell(orders))} | ${orders.map((o) => ref(o.id)).join(', ') || 'None'} |`
  }
  const head = [
    `# Work order backlog: ${plain(request.site)}, ${request.cutoff}`,
    '',
    ...(synthetic ? ['Made-up example data. These are not real work orders.', ''] : []),
    `**${lead}** ${others}`.trim(),
    '',
    HEAD,
  ]
  const tail = [
    ...(more ? [`${more} more overdue or undated orders are under Open orders.`, ''] : []),
    TAIL,
    '',
    ...table('| Measure | Orders | Remaining hours | Orders to check |', '|---|---:|---:|---|', GROUPS.map(([name, is]) => group([name, is]))),
    '',
    'These groups overlap, here and below, so never add them together. Hours measure the work left. They do not show whether a crew has time.',
    '',
    '## By stage, crew and age',
    '',
    ...table('| Group | Orders | Remaining hours | Orders to check |', '|---|---:|---:|---|', viewsOf(open).map(group)),
    '',
    '## Open orders',
    '',
    'Sorted by due date, with missing dates last. Record is the row in the export, not counting its heading.',
    '',
    ...table('| Order | Priority | Asset | Work | Crew | Stage | Hold reason | Due | Status | Age in days | Remaining hours | Record |', '|---|---|---|---|---|---|---|---|---|---:|---:|---:|', open.map((o) =>
      `| ${[ref(o.id), plain(o.priority), plain(o.asset), plain(o.work), plain(o.crew), o.stage, plain(o.blocker) || '-', o.due || 'Missing',
        o.late === null ? 'No due date' : o.late > 0 ? `${o.late} ${o.late === 1 ? 'day' : 'days'} late` : o.late === 0 ? 'Due today' : 'Upcoming', o.age, o.hours === null ? 'Missing' : o.hours / 100, o.record].join(' | ')} |`)),
    '',
    '## Source and rules',
    '',
    ...sourceOf(backlog).map(([name, value]) => `- ${name}: ${plain(value)}`),
    ...RULES.slice(0, 2).map((r) => `- ${r}`),
    '',
  ]
  return [`${head.join('\n')}\n\n`, `\n\n${tail.join('\n')}`]
}

export function writeBacklog(backlog: Backlog): string {
  const [head, tail] = frame(backlog)
  return `${head}${followUps(backlog.open).shown.map(lineOf).join('\n') || NOTHING}${tail}`
}

// The report with the follow-ups of an earlier draft in it, and nothing else from that draft.
export function keepFollowUps(report: string, draft: string): string {
  const section = sectionIn(draft)
  return section ? report.replace(`\n${HEAD}\n\n${sectionIn(report)}\n`, () => `\n${HEAD}\n\n${section}\n`) : report
}

// The part of a draft a model may change, or null when the headings around it are gone.
export function sectionIn(draft: string): string | null {
  const text = draft.replace(/\r\n/g, '\n')
  const from = text.indexOf(`\n${HEAD}\n`)
  const to = text.indexOf(`\n${TAIL}\n`)
  return from < 0 || to < from ? null : text.slice(from + HEAD.length + 2, to).trim()
}

const WORDS = 'two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty'.split(' ')
const NUMBER = new RegExp(`(?:(\\d+(?:\\.\\d+)?)|\\b(${WORDS.join('|')})\\b)(?:[\\s-]*(?:(?:remaining|labor|calendar)\\s+)*(h(?:ours?|rs?)?|d(?:ays?)?)\\b)?`, 'gi')
const MONTHS = 'January February March April May June July August September October November December'.split(' ')
const MAX_NOTE = 200

// The ways a note may write a date: 2026-12-21, December 21, Dec 21, 21 December.
function dateWords(iso: string): string[] {
  const [year, month, day] = iso.split('-').map(Number) as [number, number, number]
  const name = MONTHS[month - 1]!
  return [iso, ...[name, name.slice(0, 3)].flatMap((m) => [`${m} ${day}(?:,? ${year})?`, `${day} ${m}(?: ${year})?`])]
}

// What is wrong with a note, going only by the order it is about.
function noteProblem(note: string, o: Order, crews: readonly string[]): string | null {
  if (note.length > MAX_NOTE) return `is longer than ${MAX_NOTE} characters`
  if (/[<>[\]|`]|https?:|www\./i.test(note)) return 'has a link or markup'
  const facts = [o.id, o.asset, o.work, o.blocker, o.priority, o.crew].join(' ')
  // A number counts only as what it is: hours, days, a date, or part of a name.
  const hours = o.hours === null ? [] : [o.hours / 100]
  const days = [o.age, ...(o.late === null ? [] : [Math.abs(o.late)])]
  const names = (facts.match(/\d+(?:\.\d+)?/g) ?? []).map(Number)
  let rest = note
  for (const date of [o.due, o.opened].filter(Boolean)) for (const words of dateWords(date)) rest = rest.replace(new RegExp(`\\b${words}\\b`, 'gi'), ' ')
  for (const [, digits, word, unit] of rest.matchAll(NUMBER)) {
    const n = digits ? Number(digits) : WORDS.indexOf(word!.toLowerCase()) + 2
    const right = /^h/i.test(unit ?? '') ? hours : /^d/i.test(unit ?? '') ? days : names
    if (!right.includes(n)) return `says "${[digits ?? word, unit].filter(Boolean).join(' ')}", which is not a fact of this order`
  }
  const own = o.stage.toLowerCase()
  const state = ['ready', 'blocked', 'in progress', 'completed', 'cancelled'].find((s) => s !== own && new RegExp(`\\b${s}\\b`, 'i').test(note))
  if (state) return `says "${state}", but the order is ${own}`
  const crew = crews.find((c) => c !== o.crew && !facts.includes(c) && note.toLowerCase().includes(c.toLowerCase()))
  return crew ? `names the crew ${crew}, but the order is with ${o.crew}` : null
}

// Checks a draft against the export. Whoever wrote or approved it doesn't matter.
export function checkBacklog(backlog: Backlog, draft: string): Verdict {
  const findings: Finding[] = []
  const add = (quote: string, problem: string, fix: string) => findings.push({ quote, problem, fix })
  const text = draft.replace(/\r\n/g, '\n')
  const [head, tail] = frame(backlog)
  const section = text.startsWith(head) && text.trimEnd().endsWith(tail.trimEnd()) && text.trimEnd().length >= head.length + tail.trimEnd().length
    ? text.trimEnd().slice(head.length, -tail.trimEnd().length).trim()
    : null
  if (section === null) {
    add('', `Something outside "${HEAD}" was changed. will-bot wrote it from the export.`, `Change nothing outside "${HEAD}". will-bot has put it back.`)
  }
  const { shown } = followUps(backlog.open)
  const lines = (section ?? sectionIn(text) ?? '').split('\n').filter((l) => l.trim())
  if (shown.length === 0) {
    if (lines.join('\n') !== NOTHING) add('', 'There is nothing to follow up, but the section says something else.', `Write only: ${NOTHING}`)
  } else {
    const crews = [...new Set(backlog.open.map((o) => o.crew))]
    const left = new Map(shown.map((o) => [lineOf(o), o]))
    for (const line of lines) {
      const found = [...left].find(([start]) => line === start || line.startsWith(`${start} `))
      if (!found) {
        add(line.slice(0, 200), 'This line does not match an order that needs a follow-up, or says it twice.', 'Use the lines will-bot wrote, each once. Only add a note after the action.')
        continue
      }
      left.delete(found[0])
      const problem = noteProblem(line.slice(found[0].length).trim(), found[1], crews)
      if (problem) add(line.slice(0, 200), `The note ${problem}.`, 'Use only facts of this order, or leave the note out.')
    }
    for (const start of left.keys()) add('', `A follow-up is missing: ${start.slice(2)}`, 'Put the line back as will-bot wrote it.')
  }
  return {
    id: 'matches-the-export', title: 'Matches the export', by: 'code', score: findings.length ? 0 : MAX_SCORE, pass: findings.length === 0,
    evidence: findings.length ? 'The draft differs from what the export shows.' : `Every number, order and follow-up matches ${backlog.open.length} open orders.`, findings,
  }
}

export const FOLLOW_UP_RULES = [
  `Change only the lines under "${HEAD}". will-bot wrote everything else from the export and puts it back if it changes.`,
  'Put the lines in the order the planner should act on them, and keep each line and its action exactly as it is.',
  `After an action you may add one short note, up to ${MAX_NOTE} characters, using only facts of that same order. Leave it out when it adds nothing.`,
  'Never give a cause the export does not show.',
]

// Everything the interactive page shows. draft must have passed checkBacklog.
export function pageOf(backlog: Backlog, draft: string) {
  const { request, synthetic, pulled, open } = backlog
  const { shown, more } = followUps(open)
  const said = (sectionIn(draft) ?? '').split('\n')
  const text = (markdown: string) => markdown.replace(/\\([\\`*_[\]<>|~#])/g, '$1').replaceAll('&amp;', '&')
  const card = (key: string, label: string, is: (o: Order) => boolean) => {
    const { count, hours, unknown } = totalsOf(open.filter(is))
    return { key, label, count, hours: unknown.length ? `${hours} known hours, ${unknown.length} without` : `${hours} labor ${hours === 1 ? 'hour' : 'hours'}` }
  }
  return {
    site: request.site, cutoff: request.cutoff, synthetic, pulled, more,
    lead: leadOf(open).map(text).join(' ').trim(),
    cards: [
      card('open', 'Outstanding', () => true), card('overdue', 'Overdue', isOverdue), card('today', 'Due today', (o) => o.late === 0),
      card('ready', 'Ready', isStage('Ready')), card('blocked', 'Blocked', isStage('Blocked')), card('undated', 'No due date', (o) => o.late === null),
    ],
    // In the order the employee put them.
    followUps: said.flatMap((line) => {
      const o = shown.find((x) => line === lineOf(x) || line.startsWith(`${lineOf(x)} `))
      return o ? [{ id: o.id, action: text(actionOf(o)), note: text(line.slice(lineOf(o).length).trim()) }] : []
    }),
    orders: open.map((o) => ({ ...o, hours: o.hours === null ? null : o.hours / 100 })),
    totals: [...GROUPS, ...viewsOf(open)].map(([name, is]) => {
      const orders = open.filter(is)
      return [name, orders.length, totalsOf(orders).unknown.length ? hoursCell(orders) : totalsOf(orders).hours] as const
    }),
    source: sourceOf(backlog), rules: RULES,
  }
}
