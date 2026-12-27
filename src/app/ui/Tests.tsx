'use client'

import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { kindWords, resultWords, runCost, summary, TEST_KIND_WORDS } from '@/lib/evals'
import { tokenWords } from '@/lib/runs'
import type { BotView, EvalResult, EvalRun } from '@/lib/types'
import { api, type EvalsState } from './api'
import { Icon } from './icons'
import { timeOf } from './look'

const POLL_MS = 3000
const NO_PLAYBOOK = ''

// "Dec 21, 3:10pm"
function whenOf(iso: string): string {
  const day = new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' })
  return `${day}, ${timeOf(iso).replace(/\s?([AP])M$/i, (_, m: string) => `${m.toLowerCase()}m`)}`
}

function runLine(run: EvalRun, live: boolean): string {
  const { total } = summary(run)
  const status = run.finishedAt ? `Passed ${kindWords(run)}` : live ? `Running, ${run.results.length} of ${total} done` : `Interrupted, passed ${kindWords(run) || 'none'}`
  return [status, `playbooks ${run.playbooksVersion ?? 'not in git'}`, `$${runCost(run).toFixed(2)}`, whenOf(run.startedAt)].join(' · ')
}

function latestResult(runs: EvalRun[], testId: string): EvalResult | null {
  for (const run of runs) {
    const hit = run.results.find((r) => r.testId === testId)
    if (hit) return hit
  }
  return null
}

function Mark({ result }: { result: EvalResult }) {
  return (
    <span className={`testMark${result.pass ? ' pass' : ' fail'}`} aria-label={result.pass ? 'Passed' : 'Failed'}>
      {result.pass ? '✓' : '✗'}
    </span>
  )
}

export function Tests({ bot }: { bot: BotView }) {
  const [state, setState] = useState<EvalsState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [input, setInput] = useState('')
  const [playbook, setPlaybook] = useState(NO_PLAYBOOK)
  const [lookFor, setLookFor] = useState('')
  const [openRun, setOpenRun] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      setState(await api.evals(bot.id))
    } catch (e) {
      setError((e as Error).message)
    }
  }, [bot.id])

  useEffect(() => {
    setState(null)
    setError(null)
    setAdding(false)
    setOpenRun(null)
    void refresh()
  }, [refresh])

  const running = state?.running ?? false
  useEffect(() => {
    if (!running) return
    const t = setInterval(refresh, POLL_MS)
    return () => clearInterval(t)
  }, [running, refresh])

  const act = async (fn: () => Promise<unknown>) => {
    setError(null)
    try {
      await fn()
    } catch (e) {
      setError((e as Error).message)
    }
    await refresh()
  }

  const save = (e: FormEvent) => {
    e.preventDefault()
    void act(async () => {
      await api.addEvalTest(bot.id, { input: input.trim(), expectPlaybook: playbook || null, lookFor: lookFor.trim() })
      setAdding(false)
      setInput('')
      setPlaybook(NO_PLAYBOOK)
      setLookFor('')
    })
  }

  const current = running ? state?.runs[0] : undefined

  return (
    <section className="panelSection" aria-labelledby="tests-label">
      <div className="sectionHead">
        <h3 className="sectionLabel" id="tests-label">
          Tests
        </h3>
        {state && state.playbooks.length > 0 && !adding && (
          <button className="iconButton small" aria-label="Add test" data-tip="Add test" onClick={() => setAdding(true)}>
            <Icon name="plus" size={18} />
          </button>
        )}
      </div>
      {error && (
        <p className="formError" role="alert">
          {error}
        </p>
      )}
      {state && state.playbooks.length === 0 && <p className="mutedText">No playbooks yet. Tests check an employee&apos;s playbooks.</p>}
      {state && state.playbooks.length > 0 && (
        <>
          {adding && (
            <form className="stack routineForm" onSubmit={save}>
              <label className="fieldLabel" htmlFor="test-input">
                Request
              </label>
              <textarea id="test-input" className="field" rows={3} maxLength={4000} value={input} onChange={(e) => setInput(e.target.value)} autoFocus />
              <label className="fieldLabel" htmlFor="test-playbook">
                Playbook it should use
              </label>
              <select id="test-playbook" className="field" value={playbook} onChange={(e) => setPlaybook(e.target.value)}>
                {state.playbooks.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
                <option value={NO_PLAYBOOK}>None, answers directly</option>
              </select>
              <label className="fieldLabel" htmlFor="test-look-for">
                A good answer…
              </label>
              <input
                id="test-look-for"
                className="field"
                placeholder="hands off to Steve and drafts nothing"
                maxLength={500}
                value={lookFor}
                onChange={(e) => setLookFor(e.target.value)}
              />
              <div className="row">
                <button className="primaryButton" type="submit" disabled={!input.trim() || !lookFor.trim()}>
                  Save
                </button>
                <button className="secondaryButton" type="button" onClick={() => setAdding(false)}>
                  Cancel
                </button>
              </div>
            </form>
          )}
          {state.tests.length === 0 && !adding && <p className="mutedText">No tests yet. Add a request {bot.name} should handle.</p>}
          <ul className="memoryList">
            {state.tests.map((t) => {
              const result = latestResult(state.runs, t.id)
              return (
                <li key={t.id} className="memoryItem">
                  <span className="memoryText testInput" title={t.input}>
                    {t.input}
                  </span>
                  <span className="memoryMeta">
                    <span>
                      {TEST_KIND_WORDS[t.runId ? 'task' : 'routing']} · {t.expectPlaybook ?? 'answers directly'}
                    </span>
                    <button className="linkButton" aria-label={`Delete test: ${t.input}`} onClick={() => void act(() => api.deleteEvalTest(bot.id, t.id))}>
                      Delete
                    </button>
                  </span>
                  {result && (
                    <span className="testResult">
                      <Mark result={result} /> {resultWords(result)}
                      {result.tokens && ` Tokens: ${tokenWords(result.tokens)}.`}
                    </span>
                  )}
                </li>
              )
            })}
          </ul>
          {state.tests.length > 0 && (
            <div className="row">
              <button className="secondaryButton alignStart" type="button" disabled={running} onClick={() => void act(() => api.runEvals(bot.id))}>
                Run tests
              </button>
              {current && (
                <span className="mutedText" aria-live="polite">
                  Running {Math.min(current.results.length + 1, current.total)} of {current.total}…
                </span>
              )}
            </div>
          )}
          {state.runs.length > 0 && (
            <details className="routineHistory testHistory">
              <summary>Run history</summary>
              <ul className="handbookHistory">
                {state.runs.map((run, i) => (
                  <li key={run.id} className="testRun">
                    <button
                      className="linkButton testRunLine"
                      aria-expanded={openRun === run.id}
                      onClick={() => setOpenRun(openRun === run.id ? null : run.id)}
                    >
                      {runLine(run, running && i === 0)}
                    </button>
                    {openRun === run.id && (
                      <ul className="routineRuns">
                        {run.results.map((r) => (
                          <li key={r.testId}>
                            <span className="testResult">
                              <Mark result={r} /> <span className="testInput">{r.input}</span>
                            </span>
                            <span className="routineWhen">{resultWords(r)}</span>
                            {r.reply && (
                              <details className="routineHistory testReply">
                                <summary>Reply</summary>
                                <div className="routineDetail">{r.reply}</div>
                              </details>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </section>
  )
}
