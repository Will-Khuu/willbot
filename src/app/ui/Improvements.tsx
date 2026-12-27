'use client'

import { useCallback, useEffect, useState } from 'react'
import { compare, reasonWords, stillFailing, TRIES, VERDICT_WORDS, VERSIONS, type Suggestion } from '@/lib/improve'
import type { BotView } from '@/lib/types'
import { api, type ImprovementsState } from './api'

const POLL_MS = 5000

function progress(s: Suggestion): string {
  switch (s.status) {
    case 'found': return 'No fix written yet.'
    case 'writing': return 'Writing a fix…'
    case 'testing': return `Testing the fix: ${s.trials.filter((t) => t.passed !== null).length} of ${s.heldOut.length * VERSIONS.length * TRIES} tries done…`
    case 'ready': return VERDICT_WORDS[s.verdict ?? 'untested']
    case 'failed': return `Stopped: ${s.error ?? 'something went wrong'}`
    case 'dismissed': return 'Dismissed.'
  }
}

function SuggestionItem({ suggestion: s, act }: { suggestion: Suggestion; act: (action: 'start' | 'dismiss') => void }) {
  const [busy, setBusy] = useState(false)
  const press = (action: 'start' | 'dismiss') => {
    setBusy(true)
    act(action)
  }
  useEffect(() => setBusy(false), [s.status])
  const scores = compare(s)
  const tries = s.heldOut.length * VERSIONS.length * TRIES
  return (
    <li className="memoryItem taskTrace">
      <strong>{s.playbook}</strong>
      <span>{reasonWords(s)}.</span>
      <span className="mutedText" aria-live="polite">
        {progress(s)}
      </span>
      {s.proposal && (
        <details className="routineHistory taskMore">
          <summary>The suggested change</summary>
          <p>{s.proposal.why}</p>
          {s.proposal.changesCheck && <p>This also changes the playbook&apos;s own Check line.</p>}
          {s.proposal.edits.map((e, i) => (
            <div key={i} className="routineDetail taskDraft">
              {e.before && <del>{e.before}</del>}
              {e.before && '\n'}
              <ins>{e.after.trim()}</ins>
            </div>
          ))}
        </details>
      )}
      {s.status === 'ready' && s.trials.length > 0 && (
        <ul className="routineRuns">
          {(['current', 'suggested'] as const).map((v) => (
            <li key={v}>
              {v === 'current' ? 'Current' : 'Suggested'}: avoided the problem {scores[v].targetFixed} of {scores[v].targetTries}, passed everything {scores[v].passed} of {scores[v].tries}
            </li>
          ))}
          {stillFailing(s) && <li>Still failed with the suggested version: {stillFailing(s)}</li>}
        </ul>
      )}
      {s.file && <span className="routineDetail routineWhen">{s.file}</span>}
      {s.costUsd > 0 && <span className="routineWhen">${s.costUsd.toFixed(2)} at API prices</span>}
      <div className="row">
        {(s.status === 'found' || s.status === 'failed') && (
          <button className="secondaryButton" disabled={busy} onClick={() => press('start')}>
            {s.status === 'failed' ? 'Try again' : 'Write and test a fix'}
          </button>
        )}
        <button className="linkButton" disabled={busy} onClick={() => press('dismiss')}>
          {s.status === 'writing' || s.status === 'testing' ? 'Stop' : 'Dismiss'}
        </button>
      </div>
      {s.status === 'found' && tries > 0 && (
        <span className="routineWhen">Uses about {tries} drafts and reviews of your plan. Your playbook is not changed.</span>
      )}
    </li>
  )
}

// Playbooks that keep causing the same failure, and how each version has done.
export function Improvements({ bot }: { bot: BotView }) {
  const [state, setState] = useState<ImprovementsState | null>(null)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      setState(await api.improvements(bot.id))
    } catch (e) {
      setError((e as Error).message)
    }
  }, [bot.id])

  useEffect(() => {
    setState(null)
    setError(null)
    void refresh()
    const t = setInterval(refresh, POLL_MS)
    return () => clearInterval(t)
  }, [refresh])

  const act = async (id: string, action: 'start' | 'dismiss') => {
    setError(null)
    try {
      await api.improve(id, action)
    } catch (e) {
      setError((e as Error).message)
    }
    await refresh()
  }

  if (!error && (!state || (state.suggestions.length === 0 && state.scores.length === 0))) return null
  return (
    <section className="panelSection" aria-labelledby="improvements-label">
      <h3 className="sectionLabel" id="improvements-label">
        Improvements
      </h3>
      {error && (
        <p className="formError" role="alert">
          {error}
        </p>
      )}
      <ul className="memoryList">
        {state?.suggestions.map((s) => (
          <SuggestionItem key={s.id} suggestion={s} act={(action) => void act(s.id, action)} />
        ))}
      </ul>
      {state && state.scores.length > 0 && (
        <details className="routineHistory taskMore">
          <summary>First drafts by playbook version</summary>
          <ul className="routineRuns">
            {state.scores.map((s) => (
              <li key={`${s.playbook} ${s.version}`}>
                {s.playbook}, since {new Date(s.since).toLocaleDateString([], { month: 'short', day: 'numeric' })}: {s.passedFirst} of {s.tasks} passed the first time
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}
