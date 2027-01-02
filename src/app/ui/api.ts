import type { CatalogCard } from '@/lib/catalog'
import type { DashboardData } from '@/lib/dashboard'
import type { FileHit, Upload } from '@/lib/context'
import type { EvalTestInput } from '@/lib/evals'
import type { ImprovementsState } from '@/lib/improver'
import type { Answers, Bot, BotView, Capabilities, Chat, ChatItem, Effort, EvalFile, Handbook, HandbookVersion, MemoryEntry, Model, PastChat } from '@/lib/types'
import type { Duties, PurgePreview } from '@/lib/retire'
import type { Precheck, Routine, RoutineRun, Schedule } from '@/lib/routines'
import type { RoutineResult } from '@/lib/routineResults'
import type { Problem } from '@/lib/trace'
import type { HumanDecision, RunTrace, RunSummary } from '@/lib/runs'
import type { Item, ItemPatch } from '@/lib/items'
import type { Usage } from '@/lib/usage'
import type { RecentFile } from '@/lib/workspace'
import type { TelegramAction, TelegramSettings } from '@/lib/telegramCore'

async function call<T>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: init?.json !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: init?.json !== undefined ? JSON.stringify(init.json) : undefined,
  })
  if (!res.ok) throw new Error(await errorText(res))
  return (res.status === 204 ? null : await res.json()) as T
}

async function errorText(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string }
    return body.error ?? `Request failed (${res.status}).`
  } catch {
    return `Request failed (${res.status}).`
  }
}

// versions are newest first.
export type HandbookState = { current: Handbook; versions: HandbookVersion[] }

// draft is the last one; problems are what the task did that its workflow did not call for.
export type TraceView = RunTrace & { draft: string | null; problems: Problem[] }
// runs are newest first; playbooks are the file names in the employee's playbooks skill.
export type EvalsState = EvalFile & { running: boolean; playbooks: string[] }

// What /api/version says about the running server.
export type Version = { version: string; notes: string[] }

export type { ImprovementsState }

export const api = {
  version: () => call<Version>('/api/version'),
  telegram: () => call<TelegramSettings & { unreadable: boolean }>('/api/telegram'),
  configureTelegram: (action: TelegramAction) =>
    call<TelegramSettings & { unreadable: boolean }>('/api/telegram', { method: 'POST', json: action }),
  health: () => call<{ apiKeySet: boolean; billingVar: string | null; user: string }>('/api/health'),
  workspace: (botId: string) =>
    call<{ name: string; folder: string; files: RecentFile[] }>(`/api/workspace?botId=${encodeURIComponent(botId)}`),
  bots: () => call<BotView[]>('/api/bots'),
  orderBots: (order: string[]) => call<BotView[]>('/api/bots', { method: 'PATCH', json: { order } }),
  marketplace: () => call<CatalogCard[]>('/api/marketplace'),
  hire: (id: string) => call<Bot>(`/api/marketplace/${id}/hire`, { method: 'POST' }),
  patchBot: (
    id: string,
    patch: {
      job?: string
      paused?: boolean
      folder?: string
      extraFolders?: string[]
      model?: Model
      browser?: boolean
      router?: boolean
      pinned?: boolean
      hidden?: boolean
      managerId?: string | null
      driveLink?: string
    },
  ) =>
    call<BotView>(`/api/bots/${id}`, { method: 'PATCH', json: patch }),
  capabilities: () => call<Capabilities>('/api/capabilities'),
  dashboard: () => call<DashboardData>('/api/dashboard'),
  patchItem: (id: string, patch: ItemPatch) => call<Item>(`/api/items/${encodeURIComponent(id)}`, { method: 'PATCH', json: patch }),
  usage: () => call<Usage | null>('/api/usage'),
  duties: (id: string) => call<Duties>(`/api/bots/${id}/retire`),
  retireBot: (id: string) => call<null>(`/api/bots/${id}`, { method: 'DELETE' }),
  restoreBot: (id: string) => call<{ ok: true }>(`/api/bots/${id}/restore`, { method: 'POST' }),
  purgePreview: (id: string) => call<PurgePreview>(`/api/bots/${id}/purge`),
  // preview is the one that was on screen, so nothing else is deleted.
  purgeBot: (id: string, preview: string) => call<null>(`/api/bots/${id}/purge`, { method: 'POST', json: { preview } }),
  chat: (id: string) => call<Chat>(`/api/chats/${id}`),
  pastChats: (id: string) => call<PastChat[]>(`/api/chats/${id}/past`),
  // open is a past chat, or null for a new one.
  switchChat: (id: string, open: string | null) => call<{ ok: true }>(`/api/chats/${id}/past`, { method: 'POST', json: { open } }),
  send: (botId: string, message: string, attachments: string[], model: NonNullable<Model> | null, effort: Effort | null) =>
    call<{ ok: true }>('/api/chat', { method: 'POST', json: { botId, message, attachments, model: model ?? undefined, effort } }),
  upload: async (botId: string, file: File) =>
    call<Upload>(`/api/attachments?botId=${encodeURIComponent(botId)}`, {
      method: 'POST',
      json: { name: file.name || 'pasted-image.png', data: await base64Of(file) },
    }),
  files: (botId: string, q: string, signal?: AbortSignal) =>
    call<FileHit[]>(`/api/files?botId=${encodeURIComponent(botId)}&q=${encodeURIComponent(q)}`, { signal }),
  pickFolder: (botId: string) =>
    call<{ path: string } | { cancelled: true }>('/api/pick-folder', { method: 'POST', json: { botId } }),
  restart: (botId: string) => call<{ ok: true }>('/api/chat/restart', { method: 'POST', json: { botId } }),
  stop: (botId: string) => call<{ stopped: boolean }>('/api/chat/stop', { method: 'POST', json: { botId } }),
  decide: (id: string, decision: 'allow' | 'deny') =>
    call<{ ok: true }>(`/api/approvals/${id}`, { method: 'POST', json: { decision } }),
  answer: (id: string, answers: Answers) => call<{ ok: true }>(`/api/questions/${id}`, { method: 'POST', json: { answers } }),
  memory: (id: string) => call<MemoryEntry[]>(`/api/memory/${id}`),
  saveMemory: (id: string, entries: MemoryEntry[]) =>
    call<MemoryEntry[]>(`/api/memory/${id}`, { method: 'PUT', json: { entries } }),
  handbook: () => call<HandbookState>('/api/handbook'),
  saveHandbook: (h: Handbook) => call<HandbookState>('/api/handbook', { method: 'PUT', json: h }),
  restoreHandbook: (version: number) => call<HandbookState>('/api/handbook', { method: 'POST', json: { restore: version } }),
  routines: (botId: string) =>
    call<{ routines: RoutineWithRuns[]; keepingAwake: boolean }>(`/api/routines?botId=${encodeURIComponent(botId)}`),
  createRoutine: (botId: string, input: RoutineInput) => call<Routine>('/api/routines', { method: 'POST', json: { botId, ...input } }),
  patchRoutine: (id: string, patch: Partial<RoutineInput> & { enabled?: boolean }) =>
    call<Routine>(`/api/routines/${id}`, { method: 'PATCH', json: patch }),
  deleteRoutine: (id: string) => call<null>(`/api/routines/${id}`, { method: 'DELETE' }),
  runRoutine: (id: string) => call<Routine>(`/api/routines/${id}/run`, { method: 'POST' }),
  evals: (botId: string) => call<EvalsState>(`/api/evals/${botId}`),
  addEvalTest: (botId: string, input: EvalTestInput) => call<EvalFile>(`/api/evals/${botId}`, { method: 'POST', json: input }),
  deleteEvalTest: (botId: string, testId: string) =>
    call<EvalFile>(`/api/evals/${botId}?testId=${encodeURIComponent(testId)}`, { method: 'DELETE' }),
  runs: (botId: string) => call<RunSummary[]>(`/api/runs?botId=${encodeURIComponent(botId)}`),
  run: (id: string) => call<TraceView>(`/api/runs/${id}`),
  // ask is the question that was on screen, so a decision never lands on a newer draft.
  decideRun: (id: string, ask: string, decision: HumanDecision, note: string) =>
    call<{ ok: true }>(`/api/runs/${id}`, { method: 'POST', json: { ask, decision, note } }),
  clearRun: (id: string) => call<{ ok: true }>(`/api/runs/${id}`, { method: 'POST', json: { clear: true } }),
  stopRun: (id: string) => call<{ ok: true }>(`/api/runs/${id}`, { method: 'POST', json: { stop: true } }),
  saveTaskTest: (botId: string, runId: string) => call<EvalFile>(`/api/evals/${botId}`, { method: 'POST', json: { runId } }),
  improvements: (botId: string) => call<ImprovementsState>(`/api/improvements?botId=${encodeURIComponent(botId)}`),
  improve: (id: string, action: 'start' | 'dismiss') => call<{ ok: true }>(`/api/improvements/${id}`, { method: 'POST', json: { action } }),
  runEvals: (botId: string) => call<{ ok: true }>(`/api/evals/${botId}/run`, { method: 'POST' }),
}

function base64Of(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''))
    reader.onerror = () => reject(reader.error ?? new Error(`Could not read ${file.name}.`))
    reader.readAsDataURL(file)
  })
}

export function attachmentUrl(botId: string, path: string): string {
  return `/api/attachments/file?botId=${encodeURIComponent(botId)}&path=${encodeURIComponent(path)}`
}

export type RoutineInput = { name: string; prompt: string; schedule: Schedule; precheck: Precheck | null }
export type RoutineWithRuns = Routine & { runs: (RoutineRun & { result: RoutineResult | null })[] }

export function localError(text: string): ChatItem {
  return { kind: 'error', id: `local-${Date.now()}`, text, at: new Date().toISOString() }
}
