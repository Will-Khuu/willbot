import fs from 'node:fs'
import path from 'node:path'
import { deliverText, keepEvidence, readArtifact } from './artifacts'
import { checkBacklog, isOverdue, loadBacklog, mappingFor, pageOf, totalsOf, writeBacklog, type Loaded } from './backlog'
import { evaluationOf } from './checks'
import type { ReportPreview } from './dashboard'
import { PAGES_DIR } from './marketplace'
import type { Artifact, Evaluation, Run } from './runs'
import { readBacklogRules } from './store'

// Reports whose numbers code works out. The export is read again from the task's
// own copy every time, so nothing saved earlier can stand in for it.

const EVIDENCE = 'calculated-results.md'

function load(run: Pick<Run, 'brief'>): Loaded | null {
  const { report, sources } = run.brief
  if (!report) return null
  try {
    return loadBacklog(report, sources.map((s) => ({ name: s.name, text: readArtifact(s) })), readBacklogRules())
  } catch (e) {
    return { ok: false, reasons: [`The task's copy of the export can't be used: ${(e as Error).message}`] }
  }
}

// Why the export may not be used, or null. Always null for any other task.
export function holdReasons(run: Pick<Run, 'brief'>): string[] | null {
  const loaded = load(run)
  if (!loaded || loaded.ok) return null
  return [...loaded.reasons, 'Nothing was calculated. This task keeps the files it was given, so start a new one once this is fixed.']
}

// What a model gets to see: the calculated report instead of the export.
export function withEvidence<T extends Pick<Run, 'id' | 'brief'>>(run: T): T {
  const loaded = load(run)
  if (!loaded) return run
  if (!loaded.ok) throw new Error(loaded.reasons.join(' '))
  return { ...run, brief: { ...run.brief, sources: [keepEvidence(run.id, EVIDENCE, writeBacklog(loaded.backlog))], background: [] } }
}

// Adds what code says about a report to the checks of its draft.
export function checkReport(run: Pick<Run, 'brief'>, draft: string | null, checked: Evaluation): Evaluation {
  const loaded = load(run)
  if (!loaded || draft === null) return checked
  const verdict = loaded.ok
    ? checkBacklog(loaded.backlog, draft)
    : { ...evidenceGone, findings: loaded.reasons.map((problem) => ({ quote: '', problem, fix: 'Start a new task with a complete export.' })) }
  return evaluationOf([...checked.verdicts, verdict])
}
const evidenceGone = { id: 'matches-the-export', title: 'Matches the export', by: 'code' as const, score: 0, pass: false, evidence: 'The export can no longer be used.' }

// Why this file may not reach the user, whoever approved it, or null.
export function unreleasable(run: Pick<Run, 'brief'>, artifact: Artifact | null): string | null {
  const loaded = load(run)
  return loaded && (problemsIn(loaded, artifact).join(' ') || null)
}

function problemsIn(loaded: Loaded, artifact: Artifact | null): string[] {
  if (!loaded.ok) return loaded.reasons
  if (!artifact) return ['There is no report.']
  try {
    return checkBacklog(loaded.backlog, readArtifact(artifact)).findings.map((f) => f.problem)
  } catch (e) {
    return [(e as Error).message]
  }
}

type Preview = { ok: true; preview: ReportPreview } | { ok: false; problem: string }
// An export can be 50 MB and the dashboard asks every few seconds, so a result
// stands until its rules or one of the files it came from change in any way.
const previews = new Map<string, { stamp: string; result: Preview }>()
const MAX_PREVIEWS = 100

// The main figures of a report that may be shown right now, or why there are none.
// Null for any other task.
export function reportPreview(run: Pick<Run, 'id' | 'brief'>, artifact: Artifact | null): Preview | null {
  if (!run.brief.report) return null
  const files = [...run.brief.sources, ...(artifact ? [artifact] : [])]
  // Taken before reading, so a change during the read is seen next time.
  let stamp: string
  try {
    stamp = [mappingFor(run.brief.report, readBacklogRules())?.version, ...files.map(stampOf)].join('\n')
  } catch {
    return { ok: false, problem: 'A file this report needs is missing.' }
  }
  const known = previews.get(run.id)
  if (known?.stamp === stamp) return known.result
  const result = previewOf(run, artifact, files)
  previews.delete(run.id)
  previews.set(run.id, { stamp, result })
  if (previews.size > MAX_PREVIEWS) previews.delete(previews.keys().next().value!)
  return result
}

function stampOf({ path: file, sha256 }: Artifact): string {
  const { size, mtimeNs, ctimeNs } = fs.statSync(file, { bigint: true })
  return [file, sha256, size, mtimeNs, ctimeNs].join(' ')
}

function previewOf(run: Pick<Run, 'brief'>, artifact: Artifact | null, files: readonly Artifact[]): Preview {
  const loaded = load(run)!
  const [problem] = problemsIn(loaded, artifact)
  if (!loaded.ok || problem) return { ok: false, problem: files.reduce((text, f) => text.replaceAll(f.path, f.name), problem ?? 'The export can no longer be used.') }
  const { open, pulled, synthetic } = loaded.backlog
  const overdue = open.filter(isOverdue)
  const at = (stage: string) => totalsOf(overdue.filter((o) => o.stage === stage))
  const { count, hours, unknown } = at('Ready')
  return {
    ok: true,
    preview: {
      overdue: overdue.length, ready: count, blocked: at('Blocked').count, inProgress: at('In progress').count,
      readyHours: count > 0 && unknown.length === count ? null : hours, hoursUnknown: unknown.length, pulled, synthetic,
    },
  }
}

// A checked report as one interactive HTML file that needs no internet, or null
// for any other task. Code fills it in, so a model never writes any of it.
export function reportPage(run: Pick<Run, 'brief'>, artifact: Artifact): string | null {
  const loaded = load(run)
  if (!loaded?.ok || unreleasable(run, artifact)) return null
  // No text from the export can close the script it is in.
  const data = JSON.stringify(pageOf(loaded.backlog, readArtifact(artifact))).replaceAll('<', '\\u003c')
  return fs.readFileSync(`${PAGES_DIR}/${run.brief.report!.kind}.html`, 'utf8').replace('__DATA__', () => data)
}

// Puts the page beside its text version, under the same name, and says where it is.
export function deliverPage(run: Pick<Run, 'brief'>, artifact: Artifact, textFile: string, folder: string): string | null {
  const page = reportPage(run, artifact)
  return page && deliverText(page, `${path.parse(textFile).name}.html`, folder)
}

export const textVersion = (page: string) => page.replace(/\.html$/, '.md')
