'use client'

import { useState } from 'react'
import type { Duties, PurgePreview } from '@/lib/retire'
import type { BotView } from '@/lib/types'
import { api } from './api'

type Props = { bot: BotView; onLeft: (how: 'retired' | 'restored' | 'deleted') => Promise<void> }

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

function List({ title, lines }: { title: string; lines: string[] }) {
  if (lines.length === 0) return null
  return (
    <div>
      <h4 className="fieldLabel">{title}</h4>
      <ul className="routineRuns">
        {lines.map((line, i) => (
          <li key={`${i}-${line}`}>{line}</li>
        ))}
      </ul>
    </div>
  )
}

// Runs one request at a time and shows what went wrong.
function useAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const act = async (fn: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, act }
}

// Shows what the employee still has open before anything happens.
export function RetireEmployee({ bot, onLeft }: Props) {
  const [duties, setDuties] = useState<Duties | null>(null)
  const { busy, error, act } = useAction()
  const task = (t: Duties['asked'][number]) => (t.employee === bot.name ? t.goal : `${t.goal} (${t.employee})`)
  return (
    <div className="stack">
      {duties ? (
        <>
          <p className="detailText small">
            Retire {bot.name}? It stops working and leaves the team. Its chats, memory, tasks and files are kept, and you can restore it.
          </p>
          {duties.busy && <p className="detailText small">It is busy in its chat now. That stops.</p>}
          <List title="These tasks stop" lines={duties.stops.map(task)} />
          <List title="These routines are turned off" lines={duties.routines} />
          <List title="Still waiting for your decision, on the Dashboard" lines={duties.decisions.map(task)} />
          <List title="Others go on with these, and the results come to you" lines={duties.asked.map(task)} />
          <List title="These lose their reviewer, so you will be asked to check them" lines={duties.reviews.map(task)} />
          <List title="These tracked items stay open for you" lines={duties.items} />
          <div className="row">
            <button
              className="dangerButton"
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  await api.retireBot(bot.id)
                  await onLeft('retired')
                })
              }
            >
              Retire {bot.name}
            </button>
            <button className="secondaryButton" disabled={busy} onClick={() => setDuties(null)}>
              Cancel
            </button>
          </div>
        </>
      ) : (
        <button className="dangerButton alignStart" disabled={busy} onClick={() => void act(async () => setDuties(await api.duties(bot.id)))}>
          Retire {bot.name}…
        </button>
      )}
      {error && <p className="formError" role="alert">{error}</p>}
    </div>
  )
}

export function RetiredActions({ bot, onLeft }: Props) {
  const [preview, setPreview] = useState<PurgePreview | null>(null)
  const { busy, error, act } = useAction()
  const load = async () => setPreview(await api.purgePreview(bot.id))
  const remove = (shown: PurgePreview) =>
    act(async () => {
      try {
        await api.purgeBot(bot.id, shown.id)
      } catch (e) {
        // Often because something changed, so the next click is about what is there now.
        await load()
        throw e
      }
      await onLeft('deleted')
    })
  return (
    <section className="panelSection" aria-labelledby="retired-label">
      <h3 className="sectionLabel" id="retired-label">
        Retired{bot.retiredAt && ` on ${new Date(bot.retiredAt).toLocaleDateString()}`}
      </h3>
      <p className="detailText small">
        {bot.name} can&rsquo;t start any work. Everything it did is kept. If you restore it, its routines stay off until you turn them on.
      </p>
      <div className="row">
        <button
          className="primaryButton"
          disabled={busy}
          onClick={() =>
            void act(async () => {
              await api.restoreBot(bot.id)
              await onLeft('restored')
            })
          }
        >
          Restore {bot.name}
        </button>
        {!preview && (
          <button className="linkButton" disabled={busy} onClick={() => void act(load)}>
            Delete permanently…
          </button>
        )}
      </div>
      {preview && (
        <div className="stack">
          <List
            title="Deleted for good"
            lines={[
              `${count(preview.worked, 'task')} it worked on, with the drafts and checks${preview.waiting ? `. ${preview.waiting} still ${preview.waiting === 1 ? 'waits' : 'wait'} for your decision` : ''}`,
              `${count(preview.chats, 'chat')} and ${count(preview.memory, 'memory', 'memories')}`,
              `${count(preview.routines, 'routine')}, ${count(preview.items, 'tracked item')} and ${count(preview.tests, 'saved test')}`,
            ]}
          />
          <List
            title="Kept"
            lines={[
              `${count(preview.requested, 'task')} it asked others for, and ${preview.reviewed} it reviewed. They will say "a deleted employee"`,
              `Its working folder: ${preview.folder}`,
            ]}
          />
          {preview.delivered.length > 0 && (
            <details className="routineHistory taskMore">
              <summary>Also kept: {count(preview.delivered.length, 'finished file')}</summary>
              <ul className="routineRuns">
                {preview.delivered.map((file) => (
                  <li key={file}>{file}</li>
                ))}
              </ul>
            </details>
          )}
          <List title="Other employees' tasks that used its work, or were part of it. They are kept, but its part can't be opened from them" lines={preview.tied.map((t) => `${t.goal} (${t.employee})`)} />
          {preview.problem && <p className="formError">{preview.problem}</p>}
          <div className="row">
            <button className="dangerButton" disabled={busy || preview.problem !== null} onClick={() => void remove(preview)}>
              Delete {preview.name} and {count(preview.worked, 'task')}
            </button>
            <button className="secondaryButton" disabled={busy} onClick={() => setPreview(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {error && <p className="formError" role="alert">{error}</p>}
    </section>
  )
}
