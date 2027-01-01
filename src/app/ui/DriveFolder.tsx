'use client'

import { useState, type FormEvent } from 'react'

type Props = { name: string; folder: string | null; onSave: (link: string) => Promise<void> }

// The only place the folder can be set: the employee has no tool for it.
export function DriveFolder({ name, folder, onSave }: Props) {
  const [link, setLink] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const save = async (e: FormEvent) => {
    e.preventDefault()
    setSaving(true)
    try {
      await onSave(link.trim())
      setLink('')
      setError(null)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="panelSection" aria-labelledby="drive-label">
      <h3 className="sectionLabel" id="drive-label">
        Drive folder
      </h3>
      {folder ? (
        <p className="detailText">
          {name} reads only{' '}
          <a href={`https://drive.google.com/drive/folders/${folder}`} target="_blank" rel="noreferrer">
            this folder
          </a>{' '}
          and its subfolders.
        </p>
      ) : (
        <p className="detailText">No folder yet, so {name} can't answer anything.</p>
      )}
      <form className="stack" onSubmit={save}>
        <label className="fieldLabel" htmlFor="drive-field">
          {folder ? 'Use another folder' : 'Link of the folder'}
        </label>
        <input
          id="drive-field"
          className="field"
          placeholder="https://drive.google.com/drive/folders/…"
          value={link}
          spellCheck={false}
          onChange={(e) => setLink(e.target.value)}
        />
        {error && <p className="formError" role="alert">{error}</p>}
        <button className="secondaryButton alignStart" type="submit" disabled={saving || !link.trim()}>
          {saving ? 'Saving…' : 'Save'}
        </button>
      </form>
      {folder && <p className="mutedText">Another folder starts a fresh conversation.</p>}
    </section>
  )
}
