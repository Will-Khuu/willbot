import type { Upload } from './context'
import type { BotId } from './types'

export type DraftFile = { key: string; name: string } & (
  | { state: 'uploading' }
  | { state: 'ready'; upload: Upload }
  | { state: 'failed'; error: string }
)

export type Draft = { text: string; files: DraftFile[] }

// Per employee: the draft in the composer first, then the ones set aside, latest first.
export type Drafts = Readonly<Record<BotId, readonly Draft[]>>

export const EMPTY_DRAFT: Draft = { text: '', files: [] }

const filled = (d: Draft) => d.text.trim() !== '' || d.files.length > 0

export function draftOf(drafts: Drafts, botId: BotId): Draft {
  return drafts[botId]?.[0] ?? EMPTY_DRAFT
}

export function asideCount(drafts: Drafts, botId: BotId): number {
  return Math.max((drafts[botId]?.length ?? 0) - 1, 0)
}

export function editDraft(drafts: Drafts, botId: BotId, change: Partial<Draft>): Drafts {
  const [shown = EMPTY_DRAFT, ...aside] = drafts[botId] ?? []
  return { ...drafts, [botId]: [{ ...shown, ...change }, ...aside] }
}

// Puts prepared text in the composer. A draft already there is set aside, not replaced.
export function assignText(drafts: Drafts, botId: BotId, text: string): Drafts {
  const [shown = EMPTY_DRAFT, ...aside] = drafts[botId] ?? []
  if (!text.trim() || (shown.text === text && shown.files.length === 0)) return drafts
  return { ...drafts, [botId]: [{ text, files: [] }, ...(filled(shown) ? [shown] : []), ...aside] }
}

// Brings back the latest draft set aside. The one it replaces goes to the end of the line.
export function restoreDraft(drafts: Drafts, botId: BotId): Drafts {
  const [shown, next, ...rest] = drafts[botId] ?? []
  if (!shown || !next) return drafts
  return { ...drafts, [botId]: [next, ...rest, ...(filled(shown) ? [shown] : [])] }
}

// Clears the sent draft, so the latest one set aside returns.
export function sentDraft(drafts: Drafts, botId: BotId): Drafts {
  return { ...drafts, [botId]: (drafts[botId] ?? []).slice(1) }
}

// Finds the file by its key, because its draft may be set aside or another employee's by now.
export function landUpload(drafts: Drafts, file: DraftFile): Drafts {
  for (const [botId, list] of Object.entries(drafts)) {
    if (!list.some((d) => d.files.some((f) => f.key === file.key))) continue
    const landed = list.map((d) => ({ ...d, files: d.files.map((f) => (f.key === file.key ? file : f)) }))
    return { ...drafts, [botId]: landed }
  }
  return drafts
}

export function dropDrafts(drafts: Drafts, botId: BotId): Drafts {
  const { [botId]: _, ...rest } = drafts
  return rest
}
