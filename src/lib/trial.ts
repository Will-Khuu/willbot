import { randomUUID } from 'node:crypto'
import { readArtifact, removeRunFiles } from './artifacts'
import { draftModel, standardsFor } from './brief'
import { checkDraft } from './checks'
import { checkReport, withEvidence } from './reports'
import { addTokens, NO_TOKENS, type Criterion, type Evaluation, type Run, type Step, type Tokens } from './runs'
import { runDraft, runReview, type StepDone, type StepWatch } from './step'
import { currentNotes, refreshNotes } from './taskContext'
import type { Bot } from './types'
import { beforeDraft, helpOf, notesBeforeDraft, withHelp } from './workflow'

// Does a past task again, up to its first judged draft, to test a playbook. It
// delivers nothing, tells nobody and leaves no task behind.

const TRIAL_BUDGET_USD = 3

export type TrialResult = { evaluation: Evaluation | null; draft: string; asked: string[]; costUsd: number; tokens: Tokens; error: string | null; limited: boolean }
export type TrialOptions = {
  signal?: AbortSignal
  // A playbook text to try instead of the one in use.
  playbookText?: string
  // Judged on top of the checklist.
  extra?: Criterion[]
}

export async function tryTask(author: Bot, reviewer: Bot, past: Run, pastSteps: readonly Step[], { signal, playbookText, extra = [] }: TrialOptions = {}): Promise<TrialResult> {
  const file = past.brief.playbook?.file ?? null
  // Both versions are held to the playbook in use, so an edit can't win by asking for less.
  const now = standardsFor(author, file)
  const standards = { ...now, criteria: [...now.criteria, ...extra] }
  const notes = notesBeforeDraft(pastSteps)
  const details = [past.brief.details, ...notes.map((n) => `The user added: ${n}`)].filter(Boolean).join('\n\n')
  const { brief } = withHelp(past, helpOf(beforeDraft(pastSteps)))
  const run: Run = { ...past, id: randomUUID(), brief: { ...brief, ...standards, details, notes: refreshNotes(past.brief.notes, currentNotes(author, reviewer)) } }
  const writing: Run = playbookText === undefined ? run : { ...run, brief: { ...run.brief, playbook: standardsFor(author, file, playbookText).playbook } }

  let costUsd = 0
  let tokens = NO_TOKENS
  const watch = (): StepWatch => ({ signal: signal ?? new AbortController().signal, budgetUsd: Math.max(TRIAL_BUDGET_USD - costUsd, 0.01), onTool: () => {}, onContext: () => {} })
  const result = (over: Partial<TrialResult>): TrialResult => ({ evaluation: null, draft: '', asked: [], costUsd, tokens, error: null, limited: false, ...over })
  const broke = (step: StepDone, draft = '') => result({ draft, error: step.error ?? 'It gave no usable answer.', limited: step.limited })
  try {
    const drafted = await runDraft(withEvidence(writing), randomUUID(), author, draftModel(author, file), { do: 'draft', nodeId: 'draft', attempt: 1, revision: null }, watch())
    costUsd += drafted.costUsd
    tokens = addTokens(tokens, drafted.tokens)
    if (drafted.result?.kind === 'missing') return result({ asked: drafted.result.questions })
    if (drafted.result?.kind !== 'draft') return broke(drafted)
    const { artifact } = drafted.result
    const draft = artifact ? readArtifact(artifact) : ''
    const checked = checkReport(run, artifact && draft, checkDraft(artifact && draft, run.brief.deliverable, run.brief.rules))
    if (!checked.pass || !artifact) return result({ evaluation: checked, draft })

    let problems: string[] = []
    // A review that breaks its rules gets one more go, as in a real task.
    for (let go = 0; go < 2; go++) {
      const reviewed = await runReview(withEvidence(run), reviewer, author, notes, { do: 'review', nodeId: 'review', attempt: 1, artifact, problems }, watch())
      costUsd += reviewed.costUsd
      tokens = addTokens(tokens, reviewed.tokens)
      if (reviewed.result?.kind === 'evaluation') return result({ evaluation: reviewed.result.evaluation, draft })
      if (reviewed.result?.kind !== 'invalid_review') return broke(reviewed, draft)
      problems = reviewed.result.problems
    }
    return result({ draft, error: 'The reviewer gave two reviews that could not be trusted.' })
  } catch (e) {
    return result({ error: e instanceof Error ? e.message : String(e) })
  } finally {
    removeRunFiles(run.id)
  }
}
