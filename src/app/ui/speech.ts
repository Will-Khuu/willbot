import { speechChunks, type Listen, type Say } from '@/lib/talk'

// The browser's own speech recognition and voices.

type Recognition = {
  continuous: boolean
  interimResults: boolean
  lang: string
  start: () => void
  stop: () => void
  abort: () => void
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null
  onend: (() => void) | null
  onerror: ((e: { error: string }) => void) | null
}

function recognizer(): (new () => Recognition) | null {
  const w = window as unknown as Record<string, (new () => Recognition) | undefined>
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}

export const canListen = () => recognizer() !== null
export const canSpeak = () => 'speechSynthesis' in window

export const listen: Listen = ({ onText, onEnd }) => {
  const Ctor = recognizer()
  if (!Ctor) throw new Error('This browser has no speech recognition.')
  const rec = new Ctor()
  let error: string | null = null
  rec.continuous = true
  rec.interimResults = true
  rec.lang = navigator.language
  rec.onresult = (e) => onText(Array.from(e.results, (r) => r[0]?.transcript ?? '').join(''))
  rec.onerror = (e) => {
    error = e.error
  }
  rec.onend = () => onEnd(error)
  rec.start()
  return {
    stop: () => rec.stop(),
    abort: () => {
      rec.onresult = rec.onerror = rec.onend = null
      rec.abort()
    },
  }
}

// The better voices are extra downloads on a Mac, and "Natural" ones in Edge.
function bestVoice(): SpeechSynthesisVoice | null {
  const language = navigator.language.split('-')[0]!
  const voices = speechSynthesis.getVoices().filter((v) => v.lang.startsWith(language))
  return voices.find((v) => /premium|enhanced|natural/i.test(v.name)) ?? null
}

export const say: Say = (text, onDone) => {
  let live = true
  const chunks = speechChunks(text)
  const voice = bestVoice()
  const next = () => {
    if (!live) return
    const chunk = chunks.shift()
    if (chunk === undefined) {
      live = false
      onDone()
      return
    }
    const utterance = new SpeechSynthesisUtterance(chunk)
    utterance.lang = voice?.lang ?? navigator.language
    utterance.voice = voice
    utterance.onend = next
    utterance.onerror = next
    speechSynthesis.speak(utterance)
  }
  next()
  return () => {
    live = false
    speechSynthesis.cancel()
  }
}
