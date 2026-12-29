import fs from 'node:fs'
import { getCapabilities } from './capabilities'
import { checkEmployee, parseCorrections, type EmployeeSnapshot, type HealthReport } from './health'
import { isHr } from './hr'
import { entryOf } from './marketplace'
import { suggestionsOf } from './runStore'
import { ownItems, taskAsks } from './asks'
import { listBots, loadEvals, loadRunHistory, readRoutines, readTimeline } from './store'
import type { Bot, Capabilities, ChatItem, Connector } from './types'

function readCorrections(folder: string): string {
  try {
    return fs.readFileSync(`${folder}/corrections.md`, 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return ''
    throw e
  }
}

// Reads every other employee's files and checks them. Changes nothing, and
// makes no model call. A file that can't be read costs only its own checks.
export async function teamHealth(now: Date = new Date(), capabilities: () => Promise<Capabilities> = getCapabilities): Promise<HealthReport> {
  const unchecked: string[] = []
  const attempt = <T>(what: string, read: () => T, fallback: T): T => {
    try {
      return read()
    } catch (e) {
      console.error(`will-bot: health check could not read ${what}`, e)
      unchecked.push(`Couldn't read ${what}.`)
      return fallback
    }
  }
  const team = listBots().filter((b) => !isHr(b))
  const routines = attempt('the routines', readRoutines, [])
  const history = attempt('the routine history', loadRunHistory, {})
  const items = attempt('the tracked items', ownItems, [])
  const asks = attempt('the tasks waiting for the user', taskAsks, [])
  const chats = new Map(team.map((b) => [b.id, attempt<ChatItem[] | null>(`${b.name}'s chat`, () => readTimeline(b.id), null)]))
  const cards = [...chats.values()].flatMap((items) => items ?? []).filter((i) => i.kind === 'approval' || i.kind === 'question')

  const snapshot = (b: Bot): EmployeeSnapshot => {
    const entry = entryOf(b)
    const chat = chats.get(b.id) ?? null
    return {
      id: b.id,
      name: b.name,
      chief: b.builtin === 'chief',
      paused: b.paused,
      createdAt: b.createdAt,
      folder: b.folder,
      // The default folder is made on first use, so a new employee has none yet.
      folderMissing: !fs.existsSync(b.folder) && (chat ?? []).some((i) => i.kind === 'user'),
      pluginMissing: b.template !== null && entry === null,
      accounts: (entry?.connectors ?? []).filter((c) => c.required).map(({ name, why }) => ({ name, why })),
      chat: chat ?? [],
      chatUnreadable: chat === null,
      cards: cards.filter((c) => c.botId === b.id),
      routines: routines.filter((r) => r.botId === b.id).map((r) => ({ ...r, runs: history[r.id] ?? [] })),
      items: items.filter((i) => i.botId === b.id),
      asks: asks.filter((a) => a.ownerId === b.id).map((a) => ({ title: a.title, at: a.ask.at })),
      testRuns: attempt(`${b.name}'s tests`, () => loadEvals(b.id).runs, []),
      corrections: attempt(`${b.name}'s corrections`, () => parseCorrections(readCorrections(b.folder)), []),
      suggestions: attempt(`${b.name}'s playbook suggestions`, () => suggestionsOf(b.id), []),
    }
  }
  const snapshots = team.map(snapshot)

  // Checking accounts starts Claude Code, so only when somebody needs one.
  let connectors: Connector[] | null = null
  const needed = new Set(snapshots.flatMap((s) => s.accounts.map((a) => a.name.toLowerCase())))
  if (needed.size) {
    const caps = await capabilities().catch((e: unknown) => ({ error: String(e) }))
    const settled = !('error' in caps) && !caps.connectors.some((c) => c.status === 'pending' && needed.has(c.name.toLowerCase()))
    if (settled) connectors = caps.connectors
    else unchecked.push("Couldn't check whether accounts are signed in.")
  }
  return { findings: snapshots.flatMap((s) => checkEmployee(s, connectors, now)), unchecked }
}
