import { useEffect, useRef, useState } from 'react'
import { startTalk, type Talk, type TalkState } from '@/lib/talk'
import type { BotView, ChatItem } from '@/lib/types'
import { Icon } from './icons'
import { listen, say } from './speech'

type Props = {
  bot: BotView
  items: ChatItem[]
  onSay: (text: string) => void
  onEnd: (note: string | null) => void
}

function label(state: TalkState, name: string): string {
  switch (state.phase) {
    case 'listening':
      return state.heard || 'Listening…'
    case 'thinking':
      return `${name} is thinking…`
    case 'needsYou':
      return `${name} needs your answer above`
    case 'speaking':
      return `${name} is talking…`
    case 'ended':
      return ''
  }
}

// Takes the composer's place during a spoken conversation.
export function TalkBar({ bot, items, onSay, onEnd }: Props) {
  const [state, setState] = useState<TalkState>({ phase: 'thinking' })
  const talk = useRef<Talk | null>(null)
  const latest = useRef({ bot, items, onSay, onEnd })
  latest.current = { bot, items, onSay, onEnd }

  useEffect(() => {
    const { bot, items } = latest.current
    let mounted = true
    const started = startTalk({
      botId: bot.id,
      name: bot.name,
      items,
      status: bot.status,
      listen,
      say,
      send: (text) => latest.current.onSay(text),
      onState: (next) => {
        if (!mounted) return
        setState(next)
        if (next.phase === 'ended') latest.current.onEnd(next.note)
      },
    })
    talk.current = started
    return () => {
      mounted = false
      started.end()
    }
  }, [])

  useEffect(() => talk.current?.update(items, bot.status), [items, bot.status])

  const listening = state.phase === 'listening'
  return (
    <div className="composerPill talkBar" role="group" aria-label={`Talking with ${bot.name}`}>
      <span className={`talkMark ${state.phase}`}>
        <Icon name={listening ? 'mic' : 'voice'} size={18} />
      </span>
      <span className={`talkText${listening && state.heard ? ' heard' : ''}`} role="status">
        {label(state, bot.name)}
      </span>
      {!listening && (
        <button type="button" className="secondaryButton" onClick={() => talk.current?.interrupt()}>
          Talk now
        </button>
      )}
      <button type="button" className="pillButton roundButton" aria-label="End talk" data-tip="End talk" onClick={() => talk.current?.end()}>
        <Icon name="close" size={18} />
      </button>
    </div>
  )
}
