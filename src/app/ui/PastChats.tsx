'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { listTime } from '@/lib/chatlog'
import type { PastChat } from '@/lib/types'
import { api } from './api'
import { Icon } from './icons'

type Props = { botId: string; working: boolean; now: Date; onOpen: (chatId: string) => void }

export function PastChats({ botId, working, now, onOpen }: Props) {
  const [open, setOpen] = useState(false)
  const [chats, setChats] = useState<PastChat[] | string | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const id = useId()

  useEffect(() => {
    if (!open) return
    let current = true
    setChats(null)
    api.pastChats(botId).then(
      (list) => current && setChats(list),
      (e: Error) => current && setChats(e.message),
    )
    const away = (e: PointerEvent) => !root.current?.contains(e.target as Node) && setOpen(false)
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setOpen(false)
      button.current?.focus()
    }
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', escape)
    return () => {
      current = false
      document.removeEventListener('pointerdown', away)
      document.removeEventListener('keydown', escape)
    }
  }, [open, botId])

  const note = chats === null ? 'Loading…' : typeof chats === 'string' ? chats : chats.length === 0 ? 'No past chats yet.' : working ? 'Open one when the work is done.' : null

  return (
    <div className="rowMenu" ref={root}>
      <button
        ref={button}
        className={`iconButton${open ? ' active' : ''}`}
        aria-label="Past chats"
        data-tip={open ? undefined : 'Past chats'}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
      >
        <Icon name="history" />
      </button>
      {open && (
        <div id={id} className="menu pastChats">
          {note && <p className="pastNote" role="status">{note}</p>}
          {Array.isArray(chats) && chats.length > 0 && (
            <ul aria-label="Past chats">
              {chats.map((chat) => (
                <li key={chat.id}>
                  <button
                    className="menuItem"
                    disabled={working}
                    onClick={() => {
                      setOpen(false)
                      onOpen(chat.id)
                    }}
                  >
                    <span className="pastTitle">{chat.title}</span>
                    <time className="menuHint" dateTime={chat.at}>{listTime(chat.at, now)}</time>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
