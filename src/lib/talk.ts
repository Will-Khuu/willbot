import type { BotStatus, ChatItem } from './types'

// Turns an employee's Markdown into something worth hearing.
export function speakable(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?(```|$)/g, '\nThe code is in the chat.\n')
    .replace(/^\s*\|.*\|\s*$(\n^\s*\|.*\|\s*$)*/gm, '\nThe table is in the chat.\n')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<?https?:\/\/[^\s>)]+>?/g, 'a link')
    .replace(/^\s*(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/^\s*[-*_]{3,}\s*$/gm, '')
    .replace(/[`*~]+/g, '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => (/[.!?:;,…]$/.test(line) ? line : `${line}.`))
    .join(' ')
}

// Cuts speech for voices that can't take it whole: between sentences, else
// between clauses, else between words. Every cut is a pause the user hears.
export function speechChunks(text: string, max = 200): string[] {
  const fit = (part: string, [cut, ...finer]: RegExp[]): string[] =>
    part.length <= max || !cut ? [part] : part.split(cut).flatMap((p) => fit(p, finer))
  const chunks: string[] = []
  for (const piece of fit(text.trim(), [/(?<=[.!?])\s+/, /(?<=[,;:])\s+/, /\s+/])) {
    const last = chunks.at(-1)
    if (last !== undefined && last.length + 1 + piece.length <= max) chunks[chunks.length - 1] = `${last} ${piece}`
    else if (piece) chunks.push(piece)
  }
  return chunks
}

const PROBLEMS: Record<string, string> = {
  'not-allowed': 'Allow microphone access for this page, then try again.',
  'service-not-allowed': 'This browser has speech recognition turned off. In Safari, turn on Dictation in System Settings.',
  'audio-capture': 'No microphone found. Connect one, then try again.',
  network: "This browser couldn't reach its speech service. Check your connection, or open will-bot in Chrome, Edge or Safari.",
  'no-speech': "Didn't hear anything. Check that the right microphone is selected.",
  'language-not-supported': "This browser can't recognize speech in your language.",
}

// What to tell the user about a speech recognition error code.
export function speechProblem(code: string): string {
  return PROBLEMS[code] ?? `Speech recognition stopped (${code}). Try again.`
}

export type Listening = {
  // Finishes with what was heard so far.
  stop: () => void
  // Drops everything; no callback runs after this.
  abort: () => void
}
// onText gets everything heard so far; onEnd gets an error code, or null.
export type Listen = (on: { onText: (text: string) => void; onEnd: (error: string | null) => void }) => Listening

// How long the user can go quiet before they count as finished.
export const PAUSE_MS = 5000

// Browsers close the microphone when they like during a silence. Once something
// was heard, this opens it again until the user has been quiet for PAUSE_MS.
export const untilPause = (listen: Listen): Listen => ({ onText, onEnd }) => {
  let before = ''
  let heard = ''
  let stopping = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let ear: Listening

  const open = () => {
    ear = listen({
      onText: (text) => {
        heard = before && text ? `${before} ${text.trimStart()}` : before || text
        clearTimeout(timer)
        if (heard.trim()) {
          timer = setTimeout(() => {
            ear.abort()
            onEnd(null)
          }, PAUSE_MS)
        }
        onText(heard)
      },
      onEnd: (error) => {
        if (!stopping && heard.trim() && (!error || error === 'no-speech')) {
          before = heard.trimEnd()
          return open()
        }
        clearTimeout(timer)
        onEnd(error)
      },
    })
  }
  open()

  return {
    stop: () => {
      stopping = true
      ear.stop()
    },
    abort: () => {
      clearTimeout(timer)
      ear.abort()
    },
  }
}

// Returns a function that cuts the speech off without calling onDone.
export type Say = (text: string, onDone: () => void) => () => void

export type TalkState =
  | { phase: 'listening'; heard: string }
  | { phase: 'thinking' }
  | { phase: 'needsYou' }
  | { phase: 'speaking' }
  | { phase: 'ended'; note: string | null }

export const QUIET_MS = 60_000
const RELISTEN_MS = 300

type TalkOptions = {
  botId: string
  name: string
  // The chat so far, which is not read aloud.
  items: readonly ChatItem[]
  status: BotStatus
  listen: Listen
  say: Say
  send: (text: string) => void
  onState: (state: TalkState) => void
}

export type Talk = {
  update: (items: readonly ChatItem[], status: BotStatus) => void
  // Cuts off speech or waiting and listens now.
  interrupt: () => void
  end: (note?: string | null) => void
}

// A spoken conversation: listen, send after a pause, read the replies aloud,
// listen again. The microphone is never open while a reply is being read.
export function startTalk({ botId, name, items, status, listen, say, send, onState }: TalkOptions): Talk {
  const known = new Set(items.map((i) => i.id))
  const queue: string[] = []
  let state: TalkState = { phase: 'thinking' }
  // Sent, but the employee hasn't been seen working or answering yet.
  let awaiting = false
  let quietSince = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let ear: Listening | null = null
  let hush: (() => void) | null = null

  const set = (next: TalkState) => {
    state = next
    onState(next)
  }

  const quiet = () => {
    clearTimeout(timer)
    ear?.abort()
    ear = null
    hush?.()
    hush = null
  }

  const end = (note: string | null = null) => {
    if (state.phase === 'ended') return
    quiet()
    set({ phase: 'ended', note })
  }

  const finish = (heard: string) => {
    quiet()
    awaiting = true
    set({ phase: 'thinking' })
    send(heard.trim())
    next()
  }

  const openEar = () => {
    let heard = ''
    ear = untilPause(listen)({
      onText: (text) => {
        heard = text
        set({ phase: 'listening', heard })
      },
      onEnd: (error) => {
        ear = null
        if (heard.trim()) return finish(heard)
        // Browsers close the microphone after a few silent seconds.
        if (error && error !== 'no-speech') return end(speechProblem(error))
        if (Date.now() - quietSince >= QUIET_MS) return end('Talk ended because it was quiet for a minute.')
        clearTimeout(timer)
        timer = setTimeout(openEar, RELISTEN_MS)
      },
    })
  }

  const hear = () => {
    quiet()
    quietSince = Date.now()
    set({ phase: 'listening', heard: '' })
    openEar()
  }

  const next = () => {
    if (state.phase === 'ended' || state.phase === 'speaking') return
    // Never talk over the user; the reply is read once their message is sent.
    if (state.phase === 'listening' && state.heard.trim()) return
    const text = queue.shift()
    if (text !== undefined) {
      quiet()
      set({ phase: 'speaking' })
      hush = say(text, () => {
        hush = null
        set({ phase: 'thinking' })
        next()
      })
      return
    }
    if (state.phase === 'listening') return
    if (status === 'needs_approval') set({ phase: 'needsYou' })
    else if (awaiting || status === 'working') set({ phase: 'thinking' })
    else hear()
  }

  next()

  return {
    update: (latest, nextStatus) => {
      if (state.phase === 'ended') return
      for (const item of latest) {
        if (known.has(item.id)) continue
        known.add(item.id)
        // A teammate's words inside the Chief's chat are not the Chief's reply.
        if (item.kind !== 'error' && !(item.kind === 'assistant' && item.botId === botId)) continue
        awaiting = false
        const text = speakable(item.text)
        if (text) queue.push(text)
      }
      if (nextStatus !== 'idle') awaiting = false
      if (nextStatus === 'needs_approval' && status !== 'needs_approval') queue.push(`${name} needs your answer on the screen.`)
      status = nextStatus
      next()
    },
    interrupt: () => {
      if (state.phase === 'ended') return
      queue.length = 0
      awaiting = false
      hear()
    },
    end,
  }
}
