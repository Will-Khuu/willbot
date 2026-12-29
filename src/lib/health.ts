import { connectorState } from './catalog'
import { TEST_KIND_WORDS } from './evals'
import { reasonWords, type Suggestion } from './improve'
import { oneLine } from './memory'
import { FOLLOW_UP, localToday, type Item } from './items'
import type { Outcome, Routine, RoutineRun } from './routines'
import type { BotId, ChatItem, Connector, EvalResult, EvalRun, TestKind } from './types'

// The rules for what is wrong with an employee. Pure: healthData.ts reads the
// files, and no model is involved.

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS
const WEEK_MS = 7 * DAY_MS
const CORRECTIONS_MS = 30 * DAY_MS
const UNUSED_MS = 21 * DAY_MS
// The longest a card can wait, so a pending one older than this was lost in a restart.
const CARD_MAX_MS = 4 * HOUR_MS
const ERROR_MAX = 200

export type Correction = { date: string; playbook: string | null; request: string; did: string; wanted: string; task: string | null }
export type Account = { name: string; why: string }
export type EmployeeSnapshot = {
  id: BotId
  name: string
  chief: boolean
  paused: boolean
  createdAt: string
  folder: string
  folderMissing: boolean
  pluginMissing: boolean
  // Accounts its marketplace entry requires.
  accounts: Account[]
  // Its own chat, oldest first.
  chat: readonly ChatItem[]
  // The chat file is there but can't be read, so its age says nothing.
  chatUnreadable: boolean
  // Its cards, from any chat: a teammate working for the Chief asks in the Chief's.
  cards: readonly Extract<ChatItem, { kind: 'approval' | 'question' }>[]
  routines: readonly (Routine & { runs: readonly RoutineRun[] })[]
  items: readonly Item[]
  // Tracked tasks that wait for the user, and since when.
  asks: readonly { title: string; at: string }[]
  // Newest first.
  testRuns: readonly EvalRun[]
  corrections: readonly Correction[]
  // Playbooks that keep failing the same check, and the fix's state.
  suggestions: readonly Pick<Suggestion, 'playbook' | 'status' | 'reasons' | 'corrections' | 'verdict' | 'createdAt'>[]
}

export type FindingKind =
  | 'routine_failed' | 'routine_skipped' | 'routine_stopped' | 'errors' | 'cards' | 'needs_you'
  | 'tests' | 'corrections' | 'playbook' | 'account' | 'plugin' | 'folder' | 'unused'
export type Finding = {
  employee: string
  id: BotId
  kind: FindingKind
  // When it became worth reporting, for needsReport. Not always when it began,
  // so it is never shown. null when will-bot can't tell.
  since: string | null
  facts: string
  fix: string
}
// unchecked: what couldn't be read, one sentence each.
export type HealthReport = { findings: Finding[]; unchecked: string[] }

// Wrong at this moment, so they are reported every week until fixed.
const BROKEN_NOW: ReadonlySet<FindingKind> = new Set(['routine_failed', 'routine_skipped', 'account', 'plugin', 'folder'])

const BLOCKED: Partial<Record<Outcome, { why: string; fix: string }>> = {
  skipped_paused: { why: 'you had taken over', fix: 'Press Hand back in its chat, or pause the routine.' },
  skipped_limit: { why: 'the plan limit was reached', fix: 'Move the routine to a quieter time, or run fewer routines.' },
  skipped_decision: { why: 'it was waiting for your answer on a card', fix: 'Answer its card under Needs you.' },
  skipped_busy: { why: 'it was working for the Chief', fix: 'Move the routine to a time when the Chief is not using it.' },
  skipped_billing: { why: 'an API key was set', fix: "Remove the API key from the settings in its folder or this computer's environment." },
}

const cut = (text: string) => {
  const line = oneLine(text)
  return line.length > ERROR_MAX ? `${line.slice(0, ERROR_MAX - 1)}…` : line
}
const dayOf = (iso: string) => localToday(new Date(iso))
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
const within = (iso: string, now: Date, ms: number) => now.getTime() - Date.parse(iso) <= ms

type ErrorItem = Extract<ChatItem, { kind: 'error' }>
// followUp: started by an automatic follow-up on a tracked item, not a routine.
// replied: the last thing in it is an answer. open: nothing has ended it yet.
export type Stretch = {
  runs: ReadonlySet<string>; followUp: boolean; errors: ErrorItem[]; failed: boolean; replied: boolean
  from: string; until: string | null; open: boolean
}
export const runKey = (routineId: string, at: string) => `${routineId} ${at}`

// What followed each routine message. Routines sent in one burst share what
// follows, so all of them failed only when that ends in an error.
export function routineStretches(chat: readonly ChatItem[]): Stretch[] {
  const stretches: Stretch[] = []
  let current: (Stretch & { runs: Set<string> }) | null = null
  const close = (at: string) => {
    if (current) Object.assign(current, { until: at, open: false })
    current = null
  }
  let answered = false
  let ownMessages = 0
  for (const item of chat) {
    if (item.kind === 'routine') {
      if (!current || answered) {
        close(item.at)
        current = { runs: new Set(), followUp: false, errors: [], failed: false, replied: false, from: item.at, until: null, open: true }
        stretches.push(current)
        answered = false
        ownMessages = 0
      }
      current.runs.add(runKey(item.routineId, item.at))
      if (item.name.startsWith(FOLLOW_UP)) current.followUp = true
      ownMessages++
    } else if (item.kind === 'user') {
      // Each routine item is followed by its own message; any other ends the stretch.
      if (ownMessages > 0) ownMessages--
      else close(item.at)
    } else if (current && item.kind === 'error') {
      current.errors.push(item)
      current.failed = true
      current.replied = false
      answered = true
    } else if (current && item.kind === 'assistant') {
      current.failed = false
      current.replied = true
      answered = true
    } else if (current && item.kind === 'activity') {
      current.replied = false
      answered = true
    }
  }
  return stretches
}

function checkRoutines(e: EmployeeSnapshot, stretches: Stretch[], add: Add): void {
  const failedRun = (id: string, run: RoutineRun) => stretches.find((s) => s.runs.has(runKey(id, run.at)) && s.failed)
  for (const r of e.routines) {
    const name = JSON.stringify(r.name)
    if (!r.enabled) {
      if (r.watchFires >= 5) {
        add('routine_stopped', r.runs[0]?.at ?? r.lastRunAt,
          `Routine ${name} turned itself off after 5 runs with no reply from the user.`,
          'If it is still useful, choose Resume in its Routines menu.')
      }
      continue
    }
    const attempts = r.runs.filter((run) => run.outcome === 'ran' || run.outcome === 'precheck_failed')
    const why = (run: RoutineRun) => run.outcome === 'precheck_failed'
      ? run.detail ?? "Its precheck couldn't run."
      : failedRun(r.id, run)?.errors.at(-1)?.text ?? null
    const reasons: string[] = []
    for (const run of attempts) {
      const reason = why(run)
      if (reason === null) break
      reasons.push(reason)
    }
    if (reasons.length >= 2) {
      const precheck = attempts[0]!.outcome === 'precheck_failed'
      add('routine_failed', attempts[reasons.length - 1]!.at,
        `Routine ${name} failed on its last ${reasons.length} runs, since ${dayOf(attempts[reasons.length - 1]!.at)}. Latest error: ${cut(reasons[0]!)}`,
        precheck
          ? 'Fix its precheck command: choose Edit in its Routines menu.'
          : 'Fix the cause named in the error, then choose Run now in its Routines menu to check.')
      continue
    }
    const scheduled = r.runs.filter((run) => !run.manual)
    let skips = 0
    while (scheduled[skips] && BLOCKED[scheduled[skips]!.outcome]) skips++
    if (skips >= (r.schedule.kind === 'weekly' ? 2 : 3)) {
      const reason = BLOCKED[scheduled[0]!.outcome]!
      add('routine_skipped', scheduled[skips - 1]!.at,
        `Routine ${name} was skipped the last ${skips} times. Last reason: ${reason.why}.`, reason.fix)
    }
  }
}

function checkCards(e: EmployeeSnapshot, now: Date, add: Add): void {
  const expired = e.cards.filter((c) => within(c.at, now, WEEK_MS)
    && (c.state === 'expired' || (c.state === 'pending' && !within(c.at, now, CARD_MAX_MS))))
  if (expired.length >= 2) {
    add('cards', expired[0]!.at, `${expired.length} approvals or questions expired in the last 7 days without an answer.`,
      'Ask it to try again while you are here, or pair a phone on the Phone screen so its cards reach you.')
  }
  const old = [...e.items.filter((i) => i.status === 'needs_you').map((i) => ({ title: i.title, at: i.updatedAt })), ...e.asks]
    .filter((i) => !within(i.at, now, WEEK_MS))
  if (old.length) {
    const newest = Math.max(...old.map((i) => Date.parse(i.at)))
    add('needs_you', new Date(newest + WEEK_MS).toISOString(),
      `${plural(old.length, 'item')} waiting on the user for more than 7 days: ${old.slice(0, 3).map((i) => JSON.stringify(i.title)).join(', ')}.`,
      'Under Needs you, answer or cancel the tasks, and press Done or Dismiss on what no longer matters.')
  }
}

function checkTests(e: EmployeeSnapshot, add: Add): void {
  const [latest, previous] = e.testRuns.filter((r) => r.finishedAt !== null)
  if (!latest || !previous) return
  const before = new Map(previous.results.filter((r) => r.error === null).map((r) => [r.testId, r.pass]))
  const both = latest.results.filter((r) => r.error === null && before.has(r.testId))
  // A plan and finished work are different things, so each kind is compared with itself.
  for (const kind of ['routing', 'task'] as const) checkKind(kind, both.filter((r) => r.kind === kind), before, latest.startedAt, add)
}

function checkKind(kind: TestKind, both: readonly EvalResult[], before: ReadonlyMap<string, boolean>, at: string, add: Add): void {
  const passedNow = both.filter((r) => r.pass).length
  const passedBefore = both.filter((r) => before.get(r.testId)).length
  const stuck = both.filter((r) => !r.pass && !before.get(r.testId)).length
  if (passedBefore - passedNow < 2 && stuck === 0) return
  add('tests', at,
    `Its ${TEST_KIND_WORDS[kind].toLowerCase()}s went from ${passedBefore} to ${passedNow} passed of ${both.length}.${stuck ? ` ${plural(stuck, 'test')} failed both times.` : ''}`,
    'Open the latest run under Tests in its details to see why each one failed.')
}

function checkCorrections(e: EmployeeSnapshot, now: Date, add: Add): void {
  const recent = e.corrections.filter((c) => within(c.date, now, CORRECTIONS_MS))
  const counts = new Map<string, number>()
  for (const c of recent) if (c.playbook) counts.set(c.playbook, (counts.get(c.playbook) ?? 0) + 1)
  const repeated = [...counts].filter(([, n]) => n >= 2).map(([playbook, n]) => `${playbook} (${n})`)
  if (recent.length < 3 && !repeated.length) return
  const latest = recent.map((c) => c.date).sort().at(-1)!
  add('corrections', latest,
    `Corrected ${plural(recent.length, 'time')} in the last 30 days.${repeated.length ? ` More than once for: ${repeated.join(', ')}.` : ''}`,
    'Read corrections.md in its folder. Each entry suggests a playbook change.')
}

function checkPlaybooks(e: EmployeeSnapshot, add: Add): void {
  for (const s of e.suggestions) {
    if (s.status === 'found') add('playbook', s.createdAt, `${s.playbook} keeps causing the same problem: ${reasonWords(s)}.`, 'Under Improvements in its details, have a fix written and tested.')
    if (s.status === 'ready' && s.verdict === 'better') add('playbook', s.createdAt, `A tested fix for ${s.playbook} is waiting.`, 'Read it under Improvements in its details, and edit the playbook if you agree.')
  }
}

type Add = (kind: FindingKind, since: string | null, facts: string, fix: string) => void

// connectors is null when accounts couldn't be checked.
export function checkEmployee(e: EmployeeSnapshot, connectors: readonly Pick<Connector, 'name' | 'status'>[] | null, now: Date): Finding[] {
  const found: Finding[] = []
  const add: Add = (kind, since, facts, fix) => found.push({ employee: e.name, id: e.id, kind, since, facts, fix })
  const stretches = routineStretches(e.chat)

  if (e.folderMissing) add('folder', null, `Its working folder no longer exists: ${e.folder}`, 'Choose another under Folders in its details, or put the folder back.')
  if (e.pluginMissing) add('plugin', null, 'It is no longer in the marketplace, so it has no playbooks.', 'Update will-bot. If that does not help, it was retired.')
  for (const account of connectors ? e.accounts : []) {
    const state = connectorState(connectors!, account.name)
    if (state === 'connected') continue
    add('account', null, `${account.name} ${state === 'missing' ? "isn't set up" : 'needs you to sign in'}. It uses it for: ${account.why}`,
      `Connect ${account.name} in Claude's connector settings, then press Restart session in its chat.`)
  }
  checkRoutines(e, stretches, add)

  // A follow-up has no routine to be reported under, so its errors count here.
  // A deleted routine's don't: removing it was the fix.
  const fromRoutines = new Set(stretches.filter((s) => !s.followUp).flatMap((s) => s.errors.map((error) => error.id)))
  const errors = e.chat.filter((i): i is ErrorItem => i.kind === 'error' && within(i.at, now, WEEK_MS) && !fromRoutines.has(i.id))
  if (errors.length >= 2) {
    const last = errors.at(-1)!
    add('errors', errors[0]!.at, `${errors.length} errors in its chat in the last 7 days. Latest: ${cut(last.text)}`,
      'Fix the cause named in the error, then press Restart session in its chat.')
  }
  checkCards(e, now, add)
  checkTests(e, add)
  checkCorrections(e, now, add)
  checkPlaybooks(e, add)

  const lastUsed = Math.max(Date.parse(e.createdAt), ...e.chat.slice(-1).map((i) => Date.parse(i.at)))
  const unused = !e.chief && !e.chatUnreadable && !e.routines.some((r) => r.enabled) && now.getTime() - lastUsed >= UNUSED_MS
  if (unused) {
    add('unused', new Date(lastUsed + UNUSED_MS).toISOString(),
      `Last used on ${dayOf(new Date(lastUsed).toISOString())}, ${Math.floor((now.getTime() - lastUsed) / DAY_MS)} days ago.${e.paused ? ' It is also paused.' : ''}`,
      'Give it some work, or delete it from its details if you no longer need it.')
  }
  return found
}

// Something new since last week's checkup, or something broken right now.
export function needsReport(findings: readonly Finding[], now: Date): boolean {
  return findings.some((f) => BROKEN_NOW.has(f.kind) || (f.since !== null && within(f.since, now, WEEK_MS)))
}

// The findings as Dr Egg reads them, and as the user sees them in his chat.
// Names, titles and errors in here were written by others, so each finding is
// one line inside a block, never a prompt line of its own.
export function reportText({ findings, unchecked }: HealthReport): string {
  const line = (f: Finding) => `- ${f.employee}: ${f.facts} Fix: ${f.fix}`
  const lines = [
    ...(findings.length ? findings.map(line) : ['No problems found.']),
    ...unchecked.map((u) => `- Not checked: ${u}`),
  ]
  return ['```', ...lines.map((l) => oneLine(l).replace(/`/g, "'")), '```'].join('\n')
}

export function parseCorrections(markdown: string): Correction[] {
  return markdown.split(/^(?=## \d{4}-\d{2}-\d{2}: )/m).flatMap((entry) => {
    const date = /^## (\d{4}-\d{2}-\d{2}): /.exec(entry)?.[1]
    if (!date) return []
    const playbook = /^- \*\*Playbook:\*\* (.+)$/m.exec(entry)?.[1]?.trim()
    // A field can run over several lines, up to the next one.
    const field = (name: string) => new RegExp(`^- \\*\\*${name}:\\*\\* ([\\s\\S]*?)(?=\\n- \\*\\*|\\n*$(?![\\s\\S]))`, 'm').exec(entry)?.[1]?.trim() ?? ''
    return [{ date, playbook: playbook?.endsWith('.md') ? playbook : null, request: field('Request'), did: field('What I did'), wanted: field('What the user wanted'), task: field('Task') || null }]
  })
}
