'use client'

import { useEffect, useState, type FormEvent } from 'react'
import { today } from '@/lib/memory'
import type { Handbook as HandbookData, MemoryEntry } from '@/lib/types'
import { api, type HandbookState } from './api'
import { Icon } from './icons'

function factsText(entries: MemoryEntry[]): string {
  return entries.map((e) => e.text).join('\n')
}

// A line that matches a saved fact keeps that fact's date; a new line is dated today.
function factsFrom(text: string, existing: MemoryEntry[]): MemoryEntry[] {
  return text
    .split('\n')
    .map((line) => line.trim().replace(/^- /, '').trim())
    .filter(Boolean)
    .map((line) => existing.find((e) => e.text === line) ?? { date: today(), text: line })
}

function byLabel(by: string, nameOf: (botId: string) => string): string {
  if (by === 'user') return 'You'
  if (by === 'seed') return 'Starting draft'
  return nameOf(by)
}

export function Handbook({ nameOf, onBack }: { nameOf: (botId: string) => string; onBack: () => void }) {
  const [state, setState] = useState<HandbookState | null>(null)
  const [howWeWork, setHowWeWork] = useState('')
  const [facts, setFacts] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const show = (next: HandbookState) => {
    setState(next)
    setHowWeWork(next.current.howWeWork)
    setFacts(factsText(next.current.aboutMe))
  }

  useEffect(() => {
    let active = true
    api.handbook().then(
      (next) => { if (active) show(next) },
      (cause) => { if (active) setError(cause instanceof Error ? cause.message : 'Could not load the handbook.') },
    )
    return () => { active = false }
  }, [])

  const run = async (action: () => Promise<HandbookState>) => {
    setBusy(true)
    setError('')
    try {
      show(await action())
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save the handbook.')
    } finally {
      setBusy(false)
    }
  }

  const changed = state !== null && (howWeWork !== state.current.howWeWork || facts !== factsText(state.current.aboutMe))

  const save = (event: FormEvent) => {
    event.preventDefault()
    if (!state) return
    const next: HandbookData = { howWeWork, aboutMe: factsFrom(facts, state.current.aboutMe) }
    void run(() => api.saveHandbook(next))
  }

  const restore = (version: number) => {
    if (!window.confirm(`Restore version ${version}? It becomes the newest version; nothing is lost.`)) return
    void run(() => api.restoreHandbook(version))
  }

  return (
    <main className="chat pluginsView" aria-labelledby="handbook-title">
      <header className="paneHead">
        <button className="iconButton" aria-label="Back to chat" data-tip="Back" onClick={onBack}>
          <Icon name="chevronLeft" />
        </button>
        <h2 className="chatName" id="handbook-title">
          Handbook
        </h2>
      </header>
      <div className="pluginsScroll">
        <div className="pluginsInner">
          <p className="pluginsNote">Every employee reads this handbook. Changes apply when each employee&apos;s session next opens.</p>
          {error && <p className="formError" role="alert">{error}</p>}
          {!state && !error && <p className="mutedText" aria-live="polite">Loading the handbook…</p>}
          {state && (
            <>
              <form className="pluginGroup" onSubmit={save}>
                <h3 className="sectionLabel">
                  <label htmlFor="handbook-how">How we work</label>
                </h3>
                <textarea
                  id="handbook-how"
                  className="field"
                  rows={12}
                  maxLength={20000}
                  value={howWeWork}
                  onChange={(e) => setHowWeWork(e.target.value)}
                  disabled={busy}
                />
                <h3 className="sectionLabel">
                  <label htmlFor="handbook-about">About you</label>
                </h3>
                <p className="mutedText">One fact per line.</p>
                <textarea
                  id="handbook-about"
                  className="field"
                  rows={6}
                  value={facts}
                  onChange={(e) => setFacts(e.target.value)}
                  disabled={busy}
                />
                <button className="primaryButton alignStart" type="submit" disabled={busy || !changed}>
                  Save
                </button>
              </form>

              <section className="pluginGroup" aria-labelledby="handbook-history">
                <h3 className="sectionLabel" id="handbook-history">
                  History
                </h3>
                {state.versions.length === 0 ? (
                  <p className="mutedText">No saved versions yet.</p>
                ) : (
                  <ul className="handbookHistory">
                    {state.versions.map((v, i) => (
                      <li key={v.version} className="handbookVersion">
                        <span>
                          v{v.version} · {new Date(v.savedAt).toLocaleString()} · {byLabel(v.by, nameOf)}
                          {v.restoredFrom !== undefined && <span className="mutedText"> · Restored from v{v.restoredFrom}</span>}
                        </span>
                        {i > 0 && (
                          <button className="secondaryButton" type="button" disabled={busy} onClick={() => restore(v.version)}>
                            Restore
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </>
          )}
        </div>
      </div>
    </main>
  )
}
