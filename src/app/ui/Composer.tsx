'use client'

import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { folderName, insertMention, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS, mentionAt, type FileHit } from '@/lib/context'
import { asideCount, draftOf, editDraft, landUpload, restoreDraft, sentDraft, type DraftFile } from '@/lib/drafts'
import { isRetired } from '@/lib/employee'
import { speechProblem, untilPause, type Listening } from '@/lib/talk'
import type { BotView, ChatItem, Effort, Model, ModelCatalog } from '@/lib/types'
import { api } from './api'
import { updateDrafts, useDrafts } from './drafts'
import { FileCard } from './FileCard'
import { Icon } from './icons'
import { ModelMenu } from './ModelMenu'
import { canListen, canSpeak, listen } from './speech'
import { TalkBar } from './TalkBar'

type Mention = { start: number; caret: number; hits: FileHit[]; active: number }

type Props = {
  bot: BotView
  // Null until the chat has loaded.
  items: ChatItem[] | null
  closed: boolean
  // Behind the dashboard: still here, but out of use.
  behind: boolean
  limit: { text: string; blocks: boolean } | null
  // Files dropped on the chat, handed over by the pane.
  dropped: { files: File[]; n: number } | null
  onSend: (text: string, attachments: string[], model: NonNullable<Model> | null, effort: Effort | null) => Promise<void>
  models: ModelCatalog
}

let nextKey = 0
// A second click or Enter this soon after sending is the same press, not a new send.
const DOUBLE_PRESS_MS = 700

export function Composer({ bot, items, closed, behind, limit, dropped, models, onSend }: Props) {
  const drafts = useDrafts()
  const { text: draft, files: pending } = draftOf(drafts, bot.id)
  const aside = asideCount(drafts, bot.id)
  const setDraft = (text: string) => updateDrafts((cur) => editDraft(cur, bot.id, { text }))
  const setPending = (change: (files: DraftFile[]) => DraftFile[]) =>
    updateDrafts((cur) => editDraft(cur, bot.id, { files: change(draftOf(cur, bot.id).files) }))
  const [pick, setPick] = useState<NonNullable<Model> | null>(null)
  const [effort, setEffort] = useState<Effort | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [mention, setMention] = useState<Mention | null>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const filePicker = useRef<HTMLInputElement>(null)
  const search = useRef<AbortController | null>(null)
  const listId = useId()
  // When sending last brought an earlier draft back into the box.
  const returnedAt = useRef(0)
  const [canDictate, setCanDictate] = useState(false)
  const [canTalk, setCanTalk] = useState(false)
  const [talking, setTalking] = useState(false)
  const dictation = useRef<Listening | null>(null)
  const [recording, setRecording] = useState(false)

  useEffect(() => {
    setCanDictate(canListen())
    setCanTalk(canListen() && canSpeak())
  }, [])

  // Grow with the text until the CSS max-height, then scroll.
  useLayoutEffect(() => {
    const el = input.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [draft, talking])

  useEffect(() => () => dictation.current?.abort(), [])

  // Effort sticks per employee, like Claude Code's /effort, in this browser only.
  const effortKey = `willbot.effort.${bot.id}`
  useEffect(() => {
    try {
      setEffort((localStorage.getItem(effortKey) as Effort | null) ?? null)
    } catch {
      setEffort(null)
    }
  }, [effortKey])
  const chooseEffort = (level: Effort | null) => {
    setEffort(level)
    try {
      if (level) localStorage.setItem(effortKey, level)
      else localStorage.removeItem(effortKey)
    } catch {}
  }

  useEffect(() => {
    setNote(null)
    closeMention()
    setTalking(false)
    stopDictating()
  }, [bot.id, behind])

  const blocked = closed || limit?.blocks === true
  useEffect(() => {
    if (blocked) setTalking(false)
  }, [blocked])

  const stopDictating = () => {
    dictation.current?.abort()
    dictation.current = null
    setRecording(false)
  }

  const dictate = () => {
    if (recording) return dictation.current?.stop()
    const before = draft.trimEnd()
    let heard = ''
    setNote(null)
    dictation.current = untilPause(listen)({
      onText: (text) => {
        heard = text
        setDraft(before && heard ? `${before} ${heard.trimStart()}` : before || heard)
      },
      onEnd: (error) => {
        dictation.current = null
        setRecording(false)
        // Going quiet after saying something is a normal way to finish.
        if (error && !(error === 'no-speech' && heard)) setNote(speechProblem(error))
        input.current?.focus()
      },
    })
    setRecording(true)
  }

  const attach = (files: File[]) => {
    if (closed || files.length === 0) return
    const room = MAX_ATTACHMENTS - pending.length
    const tooBig = files.filter((f) => f.size > MAX_ATTACHMENT_BYTES)
    const fits = files.filter((f) => f.size <= MAX_ATTACHMENT_BYTES)
    const taken = fits.slice(0, Math.max(room, 0))
    const notes = [
      ...tooBig.map((f) => `${f.name} is over 20 MB.`),
      ...(fits.length > taken.length ? [`Up to ${MAX_ATTACHMENTS} files per message.`] : []),
    ]
    setNote(notes.length ? notes.join(' ') : null)
    for (const file of taken) {
      const key = `a${nextKey++}`
      const name = file.name || 'pasted-image.png'
      setPending((cur) => [...cur, { key, name, state: 'uploading' }])
      api.upload(bot.id, file).then(
        (upload) => updateDrafts((cur) => landUpload(cur, { key, name: upload.name, state: 'ready', upload })),
        (e: Error) => updateDrafts((cur) => landUpload(cur, { key, name, state: 'failed', error: e.message })),
      )
    }
  }

  useEffect(() => {
    if (dropped) attach(dropped.files)
  }, [dropped])

  const closeMention = () => {
    search.current?.abort()
    setMention(null)
  }

  const findMention = (text: string, caret: number) => {
    const at = mentionAt(text, caret)
    if (!at) return closeMention()
    search.current?.abort()
    const ctrl = new AbortController()
    search.current = ctrl
    api.files(bot.id, at.query, ctrl.signal).then(
      (hits) => {
        if (ctrl.signal.aborted) return
        setMention(hits.length ? { start: at.start, caret, hits, active: 0 } : null)
      },
      () => {},
    )
  }

  const choose = (hit: FileHit) => {
    if (!mention) return
    const next = insertMention(draft, mention.start, mention.caret, hit.path)
    setDraft(next.text)
    closeMention()
    requestAnimationFrame(() => {
      input.current?.focus()
      input.current?.setSelectionRange(next.caret, next.caret)
    })
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!mention) {
      // Enter sends and Shift+Enter starts a new line; isComposing leaves IME input alone.
      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
        e.preventDefault()
        if (!e.repeat) e.currentTarget.form?.requestSubmit()
      }
      return
    }
    const count = mention.hits.length
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const step = e.key === 'ArrowDown' ? 1 : -1
      setMention({ ...mention, active: (mention.active + step + count) % count })
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault()
      choose(mention.hits[mention.active]!)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      closeMention()
    }
  }

  const uploading = pending.some((p) => p.state === 'uploading')
  const ready = pending.flatMap((p) => (p.state === 'ready' ? [p.upload.id] : []))
  const hasContent = draft.trim() !== '' || pending.length > 0
  const canSend = (draft.trim() !== '' || ready.length > 0) && !uploading && !blocked

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!canSend || Date.now() - returnedAt.current < DOUBLE_PRESS_MS) return
    if (aside > 0) returnedAt.current = Date.now()
    // Dropped rather than finished, so a late result can't refill the box.
    stopDictating()
    void onSend(draft.trim(), ready, pick, effort)
    updateDrafts((cur) => sentDraft(cur, bot.id))
    setPick(null)
    setNote(null)
    closeMention()
  }

  const bringBack = () => {
    stopDictating()
    closeMention()
    setNote(null)
    updateDrafts((cur) => restoreDraft(cur, bot.id))
    input.current?.focus()
  }

  const placeholder = isRetired(bot)
    ? `${bot.name} is retired`
    : bot.paused
    ? `Hand back to message ${bot.name}`
    : bot.delegatedBy
      ? `${bot.name} is ${bot.statusLine.toLowerCase()}…`
      : `Message ${bot.name}`

  const optionId = (i: number) => `${listId}-${i}`

  return (
    <form className="composer" onSubmit={submit}>
      {aside > 0 && (
        <div className="keptDraft">
          <span role="status">{aside === 1 ? 'Your earlier draft is kept.' : `Your ${aside} earlier drafts are kept.`}</span>
          <button type="button" className="linkButton" onClick={bringBack}>
            Bring it back
          </button>
        </div>
      )}
      {(pending.length > 0 || note) && (
        <div className="pendingRow">
          {pending.length > 0 && (
            <ul className="pendingList" aria-label="Attachments">
              {pending.map((p) => (
                <li key={p.key}>
                  <FileCard
                    name={p.name}
                    mime={p.state === 'ready' ? p.upload.mime : ''}
                    size={p.state === 'ready' ? p.upload.size : undefined}
                    note={p.state === 'uploading' ? { text: 'Uploading…' } : p.state === 'failed' ? { text: p.error, error: true } : undefined}
                    onRemove={() => setPending((cur) => cur.filter((x) => x.key !== p.key))}
                  />
                </li>
              ))}
            </ul>
          )}
          {note && (
            <p className="formError" role="status">
              {note}
            </p>
          )}
        </div>
      )}
      {talking && items ? (
        <TalkBar
          bot={bot}
          items={items}
          onSay={(text) => void onSend(text, [], pick, effort)}
          onEnd={(why) => {
            setTalking(false)
            setNote(why)
          }}
        />
      ) : (
        <div className={`composerPill${closed ? ' closed' : ''}${recording ? ' recording' : ''}`}>
          <input
            ref={filePicker}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              attach([...(e.target.files ?? [])])
              e.target.value = ''
            }}
          />
          <button
            type="button"
            className="pillButton attachButton"
            aria-label="Attach files"
            data-tip="Attach files"
            disabled={closed}
            onClick={() => filePicker.current?.click()}
          >
            <Icon name="plus" />
          </button>
          <div className="composerField">
            {mention && (
              <ul id={listId} className="mentionList" role="listbox" aria-label="Files">
                {mention.hits.map((hit, i) => (
                  <li
                    key={hit.path}
                    id={optionId(i)}
                    role="option"
                    aria-selected={i === mention.active}
                    className="mentionOption"
                    onMouseDown={(e) => {
                      e.preventDefault()
                      choose(hit)
                    }}
                    onMouseEnter={() => setMention({ ...mention, active: i })}
                  >
                    <span className="mentionName">{hit.rel.slice(hit.rel.lastIndexOf('/') + 1)}</span>
                    <span className="mentionPath">
                      {folderName(hit.root)}/{hit.rel}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <label htmlFor="composer" className="visuallyHidden">
              Message {bot.name}. Type @ to mention a file.
            </label>
            <textarea
              ref={input}
              id="composer"
              className="composerInput"
              rows={1}
              value={draft}
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={mention !== null}
              aria-controls={mention ? listId : undefined}
              aria-activedescendant={mention ? optionId(mention.active) : undefined}
              onChange={(e) => {
                // Typing takes over from dictation, which would overwrite it.
                if (recording) stopDictating()
                setDraft(e.target.value)
                findMention(e.target.value, e.target.selectionStart ?? e.target.value.length)
              }}
              onKeyDown={onKeyDown}
              onBlur={closeMention}
              onPaste={(e) => {
                const images = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'))
                if (images.length === 0) return
                e.preventDefault()
                attach(images)
              }}
              placeholder={recording ? 'Listening…' : placeholder}
              disabled={closed}
              autoComplete="off"
            />
          </div>
          <ModelMenu catalog={models} pick={pick} effort={effort} disabled={closed} onPick={setPick} onEffort={chooseEffort} />
          {canDictate && (
            <button
              type="button"
              className={`pillButton micButton${recording ? ' on' : ''}`}
              aria-label={recording ? 'Stop dictation' : 'Dictate'}
              aria-pressed={recording}
              data-tip={recording ? 'Stop dictation' : 'Dictate'}
              disabled={closed}
              onClick={dictate}
            >
              <Icon name="mic" size={18} />
            </button>
          )}
          {canTalk && !hasContent && !recording ? (
            <button
              type="button"
              className="pillButton roundButton"
              aria-label={`Talk to ${bot.name}`}
              data-tip="Talk"
              disabled={blocked || items === null}
              onClick={() => {
                setNote(null)
                closeMention()
                setTalking(true)
              }}
            >
              <Icon name="voice" size={18} />
            </button>
          ) : (
            <button
              className="pillButton roundButton sendButton"
              type="submit"
              aria-label="Send"
              data-tip={limit?.blocks ? limit.text : uploading ? 'Waiting for uploads' : 'Send'}
              disabled={!canSend}
            >
              <Icon name="arrowUp" size={18} strokeWidth={2.25} />
            </button>
          )}
        </div>
      )}
    </form>
  )
}
