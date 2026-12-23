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

// Chrome loads its voices only once they are asked for.
if (typeof window !== 'undefined' && canSpeak()) speechSynthesis.getVoices()

// The better voices are extra downloads on a Mac, and "Natural" ones in Edge.
// Otherwise the computer's own voice, since online ones pause between pieces.
function bestVoice(): SpeechSynthesisVoice | null {
  const language = navigator.language.split('-')[0]!
  const voices = speechSynthesis.getVoices().filter((v) => v.lang.startsWith(language))
  const better = voices.filter((v) => /premium|enhanced|natural/i.test(v.name))
  return better.find((v) => v.localService) ?? better[0] ?? voices.find((v) => v.default && v.localService) ?? null
}

export const say: Say = (text, onDone) => {
  const voice = bestVoice()
  // Chrome's online voices go silent partway through a long text.
  const utterances = speechChunks(text, voice?.localService ? Infinity : undefined).map((chunk) => {
    const utterance = new SpeechSynthesisUtterance(chunk)
    utterance.lang = voice?.lang ?? navigator.language
    utterance.voice = voice
    return utterance
  })
  let live = true
  const finish = () => {
    if (!live) return
    live = false
    onDone()
  }
  const last = utterances.at(-1)
  if (last) last.onend = last.onerror = finish
  else finish()
  for (const utterance of utterances) speechSynthesis.speak(utterance)
  return () => {
    live = false
    speechSynthesis.cancel()
  }
}
