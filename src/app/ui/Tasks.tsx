'use client'

import { useCallback, useEffect, useState } from 'react'
import { isOver, spent, thousands, tokensOf, tokenWords, type HumanDecision, type RunSummary, type RunTrace, type Step, type Verdict } from '@/lib/runs'
import { hasDraft } from '@/lib/graph'
import { offersOf } from '@/lib/decide'
import { askOf, endWords } from '@/lib/workflow'
import { overlap, partName, spanOf, spanWords, stepSpan, underWay, type Span } from '@/lib/trace'
import type { BotView } from '@/lib/types'
import { api, type TraceView } from './api'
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

const titleOf = (part: string | null, attempt: number | null) => (part ? `Part "${part}"` : attempt ? `${NODE_WORDS.child} ${attempt}` : 'Help')

// The parts that worked at the same time as this one.
function beside(child: RunTrace, all: readonly RunTrace[]): string | null {
  const names = all.filter((c) => c !== child && overlap(spanOf(c), spanOf(child))).map((c) => partName(c.run)).filter((n) => n !== null)
  return names.length ? `side by side with ${names.map((n) => `"${n}"`).join(', ')}` : null
}

function Nested({ trace, start }: { trace: RunTrace; start: number }) {
  return (
    <details className="routineHistory taskMore">
      <summary>Its steps</summary>
      <Steps trace={trace} start={start} />
    </details>
  )
}

// A task's steps in order, each with the tasks it gave to others inside. start
// is when the whole task began, so times can be compared across all of them.
function Steps({ trace, start }: { trace: RunTrace; start: number }) {
  const { steps, events, children } = trace
  return (
    <ol className="routineRuns">
      {steps.map((s) => {
        const runId = s.result?.kind === 'child' ? s.result.help.runId : null
        return (
          <StepLine
            key={s.id}
            step={s}
            start={start}
            child={children.find((c) => c.run.id === runId) ?? null}
            siblings={children}
            tools={[...new Set(events.flatMap((e) => (e.stepId === s.id && e.type === 'tool' ? [String(e.data.name)] : [])))]}
          />
        )
      })}
      {underWay(trace).map((c) => (
        <li key={c.run.id}>
          <span>
            <strong>{titleOf(partName(c.run), null)}</strong> {STATUS_WORDS[c.run.status]}: {c.run.brief.goal}
          </span>
          <span className="routineWhen">
            {[spanWords(spanOf(c), start), beside(c, children), `$${spent(c.steps).toFixed(2)}`, `tokens: ${tokenWords(tokensOf(c.steps))}`].filter(Boolean).join(' · ')}
          </span>
          <Nested trace={c} start={start} />
        </li>
      ))}
    </ol>
  )
}

function StepLine({ step, start, child, siblings, tools }: { step: Step; start: number; child: RunTrace | null; siblings: readonly RunTrace[]; tools: string[] }) {
  const evaluation = step.result?.kind === 'evaluation' ? step.result.evaluation : null
  // Recording what came of another employee's task takes no time; the task itself did.
  const span: Span | null = step.node === 'child' ? child && spanOf(child) : stepSpan(step)
  const given = step.context.filter((c) => !c.leftOut)
  const leftOut = step.context.filter((c) => c.leftOut)
  const byModel = step.node === 'draft' || step.node === 'review' || step.node === 'child'
  return (
    <li>
      <span>
        <strong>
          {step.node === 'child' ? titleOf(step.nodeId, step.attempt) : `${NODE_WORDS[step.node]} ${step.attempt}`}
        </strong>{' '}
        {outcome(step)}
      </span>
      {byModel && (
        <span className="routineWhen">
          {[step.model, span && spanWords(span, start), child && beside(child, siblings), ...(step.status === 'interrupted' || step.status === 'cancelled' ? ['cost unknown'] : [`$${step.costUsd.toFixed(2)}`, `tokens: ${tokenWords(step.tokens)}`])].filter(Boolean).join(' · ')}
        </span>
      )}
      {child && <Nested trace={child} start={start} />}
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
  const [trace, setTrace] = useState<TraceView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  // The question the user is looking at, null while there is none. A newer one has
  // to be opened before it can be decided, so a button never changes under a click.
  const [seen, setSeen] = useState<string | null | undefined>(undefined)

  const refresh = useCallback(async () => {
    try {
      const fresh = await api.run(id)
      setTrace(fresh)
      setSeen((before) => (before === undefined ? (fresh.run.ask?.id ?? null) : before))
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
  const { run, steps, draft, problems } = trace
  const ask = run.status === 'waiting_human' ? askOf(run, steps) : null

  const offers = offersOf(trace)
  const isNewer = run.ask !== null && run.ask.id !== seen

  const send = async (post: () => Promise<unknown>) => {
    setError(null)
    setBusy(true)
    try {
      await post()
    } catch (e) {
      setError((e as Error).message)
    }
    setBusy(false)
    await refresh()
    onChange()
  }
  const decide = (decision: HumanDecision) => send(async () => {
    await api.decideRun(id, seen ?? '', decision, decision === 'cancel' ? '' : note)
    setNote('')
    setSeen(null)
  })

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
      {run.reason && <p className="mutedText">{endWords(run, steps)}</p>}
      {ask?.question && <p>{ask.question}</p>}
      {run.deliveredPath && <p className="routineDetail">{run.deliveredPath}</p>}
      {run.status === 'succeeded' && run.brief.report && (
        <a className="linkButton alignStart" href={`/api/runs/${run.id}/report`} target="_blank" rel="noopener noreferrer">
          Open the interactive report
        </a>
      )}
      <Steps trace={trace} start={Date.parse(run.createdAt)} />
      {problems.length > 0 && (
        <div className="formError" role="alert">
          <strong>This task did not follow its workflow. Check the result before you use it.</strong>
          <ul className="routineRuns">
            {problems.map((p, i) => (
              <li key={i}>
                {p.goal === run.brief.goal ? '' : `${p.goal} `}
                {p.text}
              </li>
            ))}
          </ul>
        </div>
      )}
      {isOver(run.status) && problems.length === 0 && <p className="routineWhen">Workflow check: right employees, right steps, right ending.</p>}
      <p className="routineWhen">
        Total ${spent(steps).toFixed(2)} at API prices · tokens: {tokenWords(tokensOf(steps))}
      </p>
      {draft && (
        <details key={isNewer ? 'newer' : 'seen'} open={isNewer} className="routineHistory taskMore">
          <summary>{run.status === 'succeeded' ? 'The file' : 'Last draft'}</summary>
          <div className="routineDetail taskDraft">{draft}</div>
        </details>
      )}
      {/* An error about the older question would contradict the notice below. */}
      {error && !isNewer && (
        <p className="formError" role="alert">
          {error}
        </p>
      )}
      {offers.note && (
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
      {isNewer && (
        <div className="stack">
          <p className="formError" role="alert">{seen ? 'This task changed after you opened it. Look at what is here now, then decide.' : 'This task needs you now. Look at what is here, then decide.'}</p>
          <button className="primaryButton alignStart" onClick={() => {
            setSeen(run.ask!.id)
            setError(null)
          }}>
            {seen ? 'Decide on this version' : 'Decide'}
          </button>
        </div>
      )}
      {!isOver(run.status) && !isNewer && (
        <div className="row">
          {offers.note && (
            <button className="primaryButton" disabled={busy} onClick={() => void decide('revise')}>
              Send back
            </button>
          )}
          {offers.approve && (
            <button className="secondaryButton" disabled={busy} onClick={() => void decide('accept')}>
              {offers.approve === 'draft' ? 'Accept as is' : 'Approve'}
            </button>
          )}
          <button className="secondaryButton" disabled={busy} onClick={() => void (run.ask ? decide('cancel') : send(() => api.stopRun(id)))}>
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
