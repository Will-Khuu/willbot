import { useEffect, useRef, useState } from 'react'
import { api, type Version } from './api'

const KEY = 'will-bot:version'
const CHECK_MS = 5 * 60_000

// Shown once after will-bot updates itself, until dismissed.
export function UpdateNote() {
  const [update, setUpdate] = useState<Version | null>(null)
  const loaded = useRef<string | null>(null)

  useEffect(() => {
    const check = async () => {
      let now: Version
      try {
        now = await api.version()
      } catch {
        return
      }
      loaded.current ??= now.version
      const seen = localStorage.getItem(KEY)
      // A first visit has nothing to compare with, so nothing is new.
      if (seen === null) localStorage.setItem(KEY, now.version)
      else setUpdate(seen === now.version ? null : now)
    }
    void check()
    const t = setInterval(check, CHECK_MS)
    return () => clearInterval(t)
  }, [])

  if (!update) return null

  const dismiss = () => {
    localStorage.setItem(KEY, update.version)
    // The server changed under this page, so it still runs the old version's code.
    if (loaded.current !== update.version) window.location.reload()
    else setUpdate(null)
  }

  return (
    <div className="updateNote" role="status">
      <p className="updateTitle">Updated to {update.version}</p>
      {update.notes.length > 0 && (
        <ul>
          {update.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
      <button className="linkButton" onClick={dismiss}>
        Got it
      </button>
    </div>
  )
}
