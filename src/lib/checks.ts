import { MAX_SCORE, REPORTS, type Criterion, type Evaluation, type Finding, type Limit, type ReportRequest, type Rules, type Verdict } from './runs'

// Checks that need no model. The rules come from Markdown the playbook's author
// writes: limits in the playbook's frontmatter, criteria in verify.md.

export const NO_RULES: Rules = { sections: [], limits: [] }

export function splitFrontmatter(text: string): { head: string; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text)
  return { head: m?.[1] ?? '', body: m ? text.slice(m[0].length) : text }
}

function setting(playbook: string, key: string): string | null {
  return new RegExp(`^${key}:[ \\t]*(.+?)[ \\t]*\\r?$`, 'm').exec(splitFrontmatter(playbook).head)?.[1] ?? null
}

const LIMIT = /^(?:(.+?)\s+)?(\d+)\s*[-–]\s*(\d+)$/

// sections: Post, Image
// words: Post 60-150
// characters: Subject 1-49
// links: Post 0-1; Email 1-1
export function parseRules(playbook: string): Rules {
  const value = (key: string) => setting(playbook, key) ?? ''
  const list = (text: string, by: string) => text.split(by).map((s) => s.trim()).filter(Boolean)
  const limits = (['words', 'characters', 'links', 'hashtags'] as const).flatMap((kind) => list(value(kind), ';').map((text): Limit => {
    const m = LIMIT.exec(text)
    if (!m || Number(m[2]) > Number(m[3])) throw new Error(`"${kind}: ${text}" should look like "${kind}: Post 60-150".`)
    return { kind, section: m[1] ?? null, min: Number(m[2]), max: Number(m[3]) }
  }))
  const sections = list(value('sections'), ',')
  for (const { section } of limits) if (section && !sections.includes(section)) sections.push(section)
  return { sections, limits }
}

// workflow: launch.json
// The file is in the workflows folder beside playbooks. None means the standard one.
export const workflowFile = (playbook: string): string | null => setting(playbook, 'workflow')

// checklist: verify-backlog.md
// A file beside verify.md that the reviewer uses instead of it.
export const checklistFile = (playbook: string): string => setting(playbook, 'checklist') ?? 'verify.md'

// report: work-order-backlog
// will-bot's own code works out the numbers of this report.
export function reportKind(playbook: string): ReportRequest['kind'] | null {
  const name = setting(playbook, 'report')
  const kind = REPORTS.find((r) => r === name) ?? null
  if (name && !kind) throw new Error(`will-bot has no report called ${JSON.stringify(name)}.`)
  return kind
}

// The rules in words, so the writer knows what will be checked.
export function describeRules({ sections, limits }: Rules): string[] {
  return [
    ...(sections.length ? [`The file has a heading for each of these sections, named exactly: ${sections.join(', ')}. None of them is empty.`] : []),
    ...limits.map((l) => `${l.section ? `The ${l.section} section` : 'The file'} has ${l.min === l.max ? l.min : `${l.min} to ${l.max}`} ${l.kind}.`),
  ]
}

const HEADING = /^(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/

export function sectionOf(text: string, title: string): string | null {
  const lines = text.split(/\r?\n/)
  const plain = (s: string) => s.replace(/[*_`:]/g, '').trim().toLowerCase()
  const at = lines.findIndex((l) => plain(HEADING.exec(l)?.[2] ?? '') === plain(title))
  if (at < 0) return null
  const level = HEADING.exec(lines[at]!)![1]!.length
  const end = lines.findIndex((l, i) => i > at && (HEADING.exec(l)?.[1]?.length ?? 9) <= level)
  return lines.slice(at + 1, end < 0 ? undefined : end).join('\n')
}

const URL = /(?:https?:\/\/|\bwww\.)[^\s)>\]]+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|org|net|io|co)\b(?:\/[^\s)>\]]*)?/gi
const HASHTAG = /(?<![\w&/])#[a-z]\w*/gi

const COMMENT = /<!--[\s\S]*?-->/g

export function count(kind: Limit['kind'], text: string): number {
  if (kind === 'hashtags') return text.match(HASHTAG)?.length ?? 0
  if (kind === 'links') {
    const urls = (text.match(URL) ?? []).map((u) => u.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[.,;:!?/]+$/, ''))
    return new Set(urls).size
  }
  // What a reader reads: no comments, addresses, tags for the author, or hashtags.
  const read = text.replace(COMMENT, ' ').replace(/\[CONFIRM[^\]]*\]/gi, ' ')
  // A line break, or marks around the whole text such as bold, are not part of it.
  if (kind === 'characters') return [...read.replace(/\s+/g, ' ').trim().replace(/^([*_`]+)(.+)\1$/, '$2')].length
  const words = read
    .replace(/\]\([^)]*\)/g, ' ')
    .replace(URL, ' ')
    .replace(HASHTAG, ' ')
    .split(/\s+/)
  return words.filter((w) => /[\p{L}\p{N}]/u.test(w)).length
}

function verdict(id: string, title: string, evidence: string, findings: Finding[]): Verdict {
  return { id, title, by: 'code', score: findings.length ? 0 : MAX_SCORE, pass: findings.length === 0, evidence, findings }
}

export function evaluationOf(verdicts: Verdict[]): Evaluation {
  return { pass: verdicts.length > 0 && verdicts.every((v) => v.pass), verdicts }
}

// text is null when the employee left no readable file.
export function checkDraft(text: string | null, name: string, rules: Rules): Evaluation {
  if (text === null) {
    return evaluationOf([verdict('file-exists', 'The file exists', `${name} is missing, empty or not text.`, [
      { quote: '', problem: `There is no usable ${name}.`, fix: `Write the whole deliverable to ${name} in the work folder.` },
    ])])
  }
  const verdicts = [verdict('file-exists', 'The file exists', `${name}, ${count('words', text)} words.`, [])]
  if (rules.sections.length) {
    const missing = rules.sections.filter((s) => sectionOf(text, s) === null)
    const empty = rules.sections.filter((s) => !missing.includes(s) && !/[\p{L}\p{N}]/u.test(sectionOf(text, s)!.replace(COMMENT, '')))
    const off = [...(missing.length ? [`Missing: ${missing.join(', ')}.`] : []), ...(empty.length ? [`Empty: ${empty.join(', ')}.`] : [])]
    verdicts.push(verdict('sections', 'Every section is there', off.join(' ') || rules.sections.join(', '), [
      ...missing.map((s) => ({ quote: '', problem: `There is no "${s}" heading.`, fix: `Add a "## ${s}" section.` })),
      ...empty.map((s) => ({ quote: '', problem: `There is nothing under "${s}".`, fix: `Write the ${s} section.` })),
    ]))
  }
  for (const limit of rules.limits) {
    const part = limit.section ? sectionOf(text, limit.section) : text
    // The missing section is already a finding.
    if (part === null) continue
    const n = count(limit.kind, part)
    const where = limit.section ?? 'the file'
    const range = limit.min === limit.max ? `${limit.min}` : `${limit.min} to ${limit.max}`
    const ok = n >= limit.min && n <= limit.max
    verdicts.push(verdict(`${limit.kind}-${(limit.section ?? 'file').toLowerCase().replace(/\W+/g, '-')}`, `Number of ${limit.kind} in ${where}`,
      `${n} ${limit.kind}, allowed ${range}.`,
      ok ? [] : [{ quote: '', problem: `${where} has ${n} ${limit.kind}; the limit is ${range}.`, fix: n > limit.max ? `Cut ${n - limit.max}.` : `Add ${limit.min - n}.` }]))
  }
  return evaluationOf(verdicts)
}

// Reads the numbered list in verify.md: "1. **Sourced.** Every claim …".
export function parseCriteria(verify: string): { guide: string; criteria: Criterion[] } {
  const lines = verify.split(/\r?\n/)
  const first = lines.findIndex((l) => /^\d+\.\s/.test(l))
  if (first < 0) return { guide: '', criteria: [] }
  const criteria: Criterion[] = []
  for (const line of lines.slice(first)) {
    const item = /^\d+\.\s+(.*)$/.exec(line)
    if (item) {
      const named = /^\*\*(.+?)\*\*\s*(.*)$/.exec(item[1]!)
      const title = (named?.[1] ?? item[1]!).replace(/[.:]$/, '').trim()
      const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40)
      const taken = criteria.some((c) => c.id === slug)
      criteria.push({ id: taken || !slug ? `${slug}-${criteria.length + 1}` : slug, title, text: item[1]!.replace(/\*\*/g, '').trim() })
    } else if (/^\s+\S/.test(line)) criteria.at(-1)!.text += ` ${line.trim()}`
    else if (line.trim()) break
  }
  return { guide: lines.slice(0, first).filter((l) => !/^#\s/.test(l)).join('\n').trim(), criteria }
}

// For an employee whose playbooks have no verify.md.
export const DEFAULT_CRITERIA: Criterion[] = [
  { id: 'follows-the-brief', title: 'Follows the brief', text: 'It does what the task asks, for the reader the task names, and nothing it rules out.' },
  { id: 'complete', title: 'Complete', text: 'Nothing the task or the playbook asks for is missing.' },
  { id: 'accurate', title: 'Accurate', text: 'Every fact, name, number and date matches the sources.' },
  { id: 'clear', title: 'Clear', text: 'The reader can follow it the first time. It has no filler or repetition.' },
]
