'use client'

import { useCallback, useEffect, useState } from 'react'
import { isOver, REASON_WORDS, spent, thousands, tokensOf, tokenWords, type HumanDecision, type RunSummary, type RunTrace, type Step, type Verdict } from '@/lib/runs'
import { hasDraft } from '@/lib/graph'
import { askOf } from '@/lib/workflow'
import type { BotView } from '@/lib/types'
import { api } from './api'
import { timeOf } from './look'

const POLL_MS = 3000

const STATUS_WORDS: Record<RunSummary['status'], string> = {
  queued: 'Waiting to start', running: 'Working', waiting_child: 'Waiting for another employee', waiting_human: 'Needs you', succeeded: 'Done', failed: 'Failed', cancelled: 'Cancelled',
}
const NODE_WORDS: Record<Step['node'], string> = { draft: 'Draft', check: 'Checks', review: 'Review', child: 'Help for draft', combine: 'Joined file', human: 'Answer' }
const STEP_WORDS: Record<Step['status'], string> = {
  running: 'working', done: 'done', error: 'failed, tried again', interrupted: 'interrupted, started again', deferred: 'waited for the plan limit', cancelled: 'cancelled',
}


function outcome(step: Step): string {
  const { result } = step
  if (!result) return step.error ? `${STEP_WORDS[step.status]}: ${step.error}` : STEP_WORDS[step.status]
  switch (result.kind) {
    case 'draft': return result.artifact ? result.summary : 'said it was done, but left no usable file'
    case 'help': return `asked for help: ${result.request.goal}`
    case 'child': return result.help.status === 'succeeded' ? `${result.help.employee} made ${result.help.artifact?.name}. ${result.help.text}` : `${result.help.employee} did not deliver: ${result.help.text}`
    case 'missing': return `needs answers: ${result.questions.join(' ')}`
    case 'invalid_review': return `review rejected: ${result.problems.join(' ')}`
    case 'human': return `${result.by === 'user' ? 'you' : 'from chat'}: ${result.decision}${result.note ? `, "${result.note}"` : ''}`
    case 'evaluation': {
      const passed = result.evaluation.verdicts.filter((v) => v.pass).length
      return `${passed} of ${result.evaluation.verdicts.length} passed`
    }
  }
}

function VerdictLine({ verdict: v }: { verdict: Verdict }) {
  return (
    <li>
      <span className="testResult">
        <span className={`testMark${v.pass ? ' pass' : ' fail'}`} aria-label={v.pass ? 'Passed' : 'Failed'}>
          {v.pass ? '✓' : '✗'}
        </span>
        <span>
          {v.title}. {v.evidence}
        </span>
      </span>
      {v.findings.map((f, i) => (
        <p key={i} className="taskFinding">
          {f.quote && <q>{f.quote}</q>} {f.problem} Fix: {f.fix}
        </p>
      ))}
    </li>
  )
}

function StepLine({ step, tools }: { step: Step; tools: string[] }) {
  const evaluation = step.result?.kind === 'evaluation' ? step.result.evaluation : null
  const seconds = step.endedAt ? Math.round((Date.parse(step.endedAt) - Date.parse(step.startedAt)) / 1000) : null
  const given = step.context.filter((c) => !c.leftOut)
  const leftOut = step.context.filter((c) => c.leftOut)
  const byModel = step.node === 'draft' || step.node === 'review' || step.node === 'child'
  return (
    <li>
      <span>
        <strong>
          {step.node === 'child' && step.nodeId ? `Part "${step.nodeId}"` : `${NODE_WORDS[step.node]} ${step.attempt}`}
        </strong>{' '}
        {outcome(step)}
      </span>
      {byModel && (
        <span className="routineWhen">
          {[step.model, seconds !== null && step.node !== 'child' && `${seconds}s`, ...(step.status === 'interrupted' || step.status === 'cancelled' ? ['cost unknown'] : [`$${step.costUsd.toFixed(2)}`, `tokens: ${tokenWords(step.tokens)}`])].filter(Boolean).join(' · ')}
        </span>
      )}
      {evaluation && (
        <details className="routineHistory taskMore">
          <summary>Scores</summary>
          <ul className="routineRuns">
            {evaluation.verdicts.map((v) => (
              <VerdictLine key={v.id} verdict={v} />
            ))}
          </ul>
        </details>
      )}
      {step.context.length > 0 && (
        <details className="routineHistory taskMore">
          <summary>What it was given</summary>
          <ul className="routineRuns">
            {given.map((c, i) => (
              <li key={i}>
                {c.what}: {c.source}
                {c.chars > 0 && ` (${thousands(c.chars)} characters, version ${c.sha256.slice(0, 6)})`}
              </li>
            ))}
            {tools.length > 0 && <li>Used: {tools.join(', ')}</li>}
          </ul>
          {leftOut.length > 0 && (
            <>
              <strong>Left out, nothing to do with this task</strong>
              <ul className="routineRuns">
                {leftOut.map((c, i) => (
                  <li key={i}>
                    {c.what}: {c.source}
                  </li>
                ))}
              </ul>
            </>
          )}
        </details>
      )}
    </li>
  )
}

function Trace({ id, live, onChange, onTestSaved }: { id: string; live: boolean; onChange: () => void; onTestSaved: () => void }) {
  const [trace, setTrace] = useState<(RunTrace & { draft: string | null }) | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)

  const refresh = useCallback(async () => {
    try {
      setTrace(await api.run(id))
    } catch (e) {
      setError((e as Error).message)
    }
  }, [id])

  useEffect(() => {
    void refresh()
    if (!live) return
    const t = setInterval(refresh, POLL_MS)
    return () => clearInterval(t)
  }, [live, refresh])

  if (!trace) return <p className={error ? 'formError' : 'mutedText'}>{error ?? 'Loading…'}</p>
  const { run, steps, events, draft } = trace
  const ask = run.status === 'waiting_human' ? askOf(run, steps) : null

  const decide = async (decision: HumanDecision) => {
    setError(null)
    setBusy(true)
    try {
      await api.decideRun(id, decision, note)
      setNote('')
    } catch (e) {
      setError((e as Error).message)
    }
    setBusy(false)
    await refresh()
    onChange()
  }

  const saveTest = async () => {
    setError(null)
    try {
      await api.saveTaskTest(run.employeeId, id)
      setSaved(true)
      onTestSaved()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  return (
    <div className="stack taskTrace">
      {run.reason && <p className="mutedText">{REASON_WORDS[run.reason]}</p>}
      {ask?.question && <p>{ask.question}</p>}
      {run.deliveredPath && <p className="routineDetail">{run.deliveredPath}</p>}
      <ol className="routineRuns">
        {steps.map((s) => (
          <StepLine
            key={s.id}
            step={s}
            tools={[...new Set(events.flatMap((e) => (e.stepId === s.id && e.type === 'tool' ? [String(e.data.name)] : [])))]}
          />
        ))}
      </ol>
      <p className="routineWhen">
        Total ${spent(steps).toFixed(2)} at API prices · tokens: {tokenWords(tokensOf(steps))}
      </p>
      {draft && (
        <details className="routineHistory taskMore">
          <summary>{run.status === 'succeeded' ? 'The file' : 'Last draft'}</summary>
          <div className="routineDetail taskDraft">{draft}</div>
        </details>
      )}
      {error && (
        <p className="formError" role="alert">
          {error}
        </p>
      )}
      {run.status === 'waiting_human' && (
        <>
          <label className="fieldLabel" htmlFor={`task-note-${id}`}>
            Your answer, or what to change
          </label>
          <textarea id={`task-note-${id}`} className="field" rows={3} maxLength={10_000} value={note} onChange={(e) => setNote(e.target.value)} />
        </>
      )}
      {run.status === 'succeeded' && run.brief.criteria.length > 0 && hasDraft(run.workflow) && (
        <button className="linkButton alignStart" disabled={saved} onClick={() => void saveTest()}>
          {saved ? 'Saved under Tests of the employee who did it' : 'Save as a test'}
        </button>
      )}
      {!isOver(run.status) && (
        <div className="row">
          {run.status === 'waiting_human' && (
            <button className="primaryButton" disabled={busy} onClick={() => void decide('revise')}>
              Send back
            </button>
          )}
          {ask && (draft || !ask.final) && (
            <button className="secondaryButton" disabled={busy} onClick={() => void decide('accept')}>
              {ask.final ? 'Accept as is' : 'Approve'}
            </button>
          )}
          <button className="secondaryButton" disabled={busy} onClick={() => void decide('cancel')}>
            Cancel task
          </button>
        </div>
      )}
    </div>
  )
}

// Tracked tasks this employee asked for, did or reviewed.
export function Tasks({ bot, onTestSaved }: { bot: BotView; onTestSaved: () => void }) {
  const [runs, setRuns] = useState<RunSummary[]>([])
  const [open, setOpen] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      setRuns(await api.runs(bot.id))
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    }
  }, [bot.id])

  useEffect(() => {
    setRuns([])
    setOpen(null)
    void refresh()
    const t = setInterval(refresh, POLL_MS)
    return () => clearInterval(t)
  }, [refresh])

  if (runs.length === 0 && !error) return null
  return (
    <section className="panelSection" aria-labelledby="tasks-label">
      <h3 className="sectionLabel" id="tasks-label">
        Tasks
      </h3>
      {error && (
        <p className="formError" role="alert">
          {error}
        </p>
      )}
      <ul className="memoryList">
        {runs.map((r) => (
          <li key={r.id} className="memoryItem">
            <button className="linkButton taskLine" aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? null : r.id)}>
              {r.goal}
            </button>
            <span className="memoryMeta">
              <span>
                {STATUS_WORDS[r.status]} · {r.employee}
                {r.requester && ` for ${r.requester}`} · {timeOf(r.createdAt)}
              </span>
            </span>
            {open === r.id && <Trace id={r.id} live={!isOver(r.status)} onChange={() => void refresh()} onTestSaved={onTestSaved} />}
          </li>
        ))}
      </ul>
    </section>
  )
}
