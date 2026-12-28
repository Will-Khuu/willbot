import { keepEvidence, readArtifact } from './artifacts'
import { checkBacklog, loadBacklog, writeBacklog, type Loaded } from './backlog'
import { evaluationOf } from './checks'
import type { Artifact, Evaluation, Run } from './runs'

// Reports whose numbers code works out. The export is read again from the task's
// own copy every time, so nothing saved earlier can stand in for it.

const EVIDENCE = 'calculated-results.md'

function load(run: Pick<Run, 'brief'>): Loaded | null {
  const { report, sources } = run.brief
  if (!report) return null
  try {
    return loadBacklog(report, sources.map((s) => ({ name: s.name, text: readArtifact(s) })))
  } catch (e) {
    return { ok: false, reasons: [`The task's copy of the export can't be used: ${(e as Error).message}`] }
  }
}

// Why the export may not be used, or null. Always null for any other task.
export function holdReasons(run: Pick<Run, 'brief'>): string[] | null {
  const loaded = load(run)
  if (!loaded || loaded.ok) return null
  return [...loaded.reasons, 'Nothing was calculated. This task keeps the files it was given, so start a new one once the export is right.']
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
  if (!loaded) return null
  if (!loaded.ok) return loaded.reasons.join(' ')
  if (!artifact) return 'There is no report.'
  try {
    return checkBacklog(loaded.backlog, readArtifact(artifact)).findings.map((f) => f.problem).join(' ') || null
  } catch (e) {
    return (e as Error).message
  }
}
