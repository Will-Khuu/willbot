import { clockTime } from './chatlog'
import type { Commitment, ReportPreview } from './dashboard'
import { dueLabel, localToday, type Item } from './items'
import { clockLabel, dayWord } from './routines'

// The dashboard's dates and sentences. Pure: `now` always comes from the caller.

const DAY_MS = 86_400_000

// Noon keeps a plain date on its own day in every time zone.
const atNoon = (date: string) => new Date(`${date}T12:00:00`)
const longDate = (at: Date) => at.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

export const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

export function todayWords(now: Date): string {
  return now.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })
}

export function greeting(now: Date): string {
  const hour = now.getHours()
  return hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'
}

export function dueWords(due: string | null, now: Date): string | null {
  if (due === localToday(now)) return 'Due today'
  return dueLabel({ status: 'needs_you', due } as Item, now)
}

export function followUpWords(c: Pick<Commitment, 'followUp' | 'dated' | 'isDue'>, now: Date): string | null {
  if (!c.followUp) return null
  if (!c.dated) return c.isDue ? 'Follow up today' : `Checks back ${dayWord(atNoon(c.followUp), now)}`
  const today = localToday(now)
  if (c.followUp < today) return 'Follow-up overdue'
  return c.followUp === today ? 'Follow up today' : dueWords(c.followUp, now)
}

function daysSince(iso: string, now: Date): number {
  const [from, to] = [atNoon(localToday(new Date(iso))), atNoon(localToday(now))]
  return Math.max(0, Math.round((+to - +from) / DAY_MS))
}

export function waitingWords(since: string, now: Date): string {
  const days = daysSince(since, now)
  return days === 0 ? 'Waiting since today' : `Waiting ${plural(days, 'day')}`
}

// A request the user edits and sends to the employee. It holds only what is
// recorded about this one commitment.
export function reminderText(c: Commitment, now: Date): string {
  const days = daysSince(c.since, now)
  return [
    'Draft a reminder about something we are waiting for. Do not send it or contact anyone. Show me the draft here first.',
    '',
    `Waiting for: ${c.title}`,
    ...(c.detail ? [`Details: ${c.detail}`] : []),
    `Waiting since: ${longDate(new Date(c.since))}${days ? ` (${plural(days, 'day')})` : ''}`,
    ...(c.followUp && c.dated ? [`Follow-up date: ${longDate(atNoon(c.followUp))}`] : []),
    ...(c.link ? [`Link: ${c.link}`] : []),
    '',
    'Use only these details. If you need anything else, such as who it should go to, ask me.',
  ].join('\n')
}

export function reportHeadline({ overdue, ready }: Pick<ReportPreview, 'overdue' | 'ready'>): string {
  if (overdue === 0) return 'No jobs are overdue'
  if (overdue === 1) return `The 1 overdue job is ${ready ? '' : 'not '}ready to schedule`
  if (ready === 0) return `None of the ${overdue} overdue jobs are ready to schedule`
  if (ready === overdue) return `All ${overdue} overdue jobs are ready to schedule`
  return `Of ${overdue} overdue jobs, ${ready} ${ready === 1 ? 'is' : 'are'} ready to schedule`
}

export type ReportPart = { kind: 'ready' | 'blocked' | 'progress' | 'other'; count: number; label: string }

// Overdue jobs still in planning have no count of their own, so they are what is left.
export function reportParts(p: Pick<ReportPreview, 'overdue' | 'ready' | 'blocked' | 'inProgress'>): ReportPart[] {
  const parts: ReportPart[] = [
    { kind: 'ready', count: p.ready, label: 'ready' },
    { kind: 'blocked', count: p.blocked, label: 'blocked' },
    { kind: 'progress', count: p.inProgress, label: 'in progress' },
    { kind: 'other', count: p.overdue - p.ready - p.blocked - p.inProgress, label: 'other' },
  ]
  return parts.filter((part) => part.count > 0)
}

export function readyHoursWords({ ready, readyHours, hoursUnknown }: Pick<ReportPreview, 'ready' | 'readyHours' | 'hoursUnknown'>): string | null {
  if (ready === 0) return null
  if (readyHours === null) return `The hours for the ready ${ready === 1 ? 'job are' : 'jobs are'} unknown.`
  const hours = `${plural(readyHours, 'hour')} of work`
  if (hoursUnknown === 0) return `${hours} in the ready ${ready === 1 ? 'job' : 'jobs'}.`
  return `${hours} known. ${plural(hoursUnknown, 'ready job')} ${hoursUnknown === 1 ? 'has' : 'have'} no hours recorded.`
}

// The export says when it was pulled as "2026-12-28 06:00 (local time)", on the clock where it was pulled.
export function pulledWords(pulled: string, now: Date): string {
  const [, date, hour, minute] = /^(\d{4}-\d\d-\d\d)[ T](\d\d):(\d\d)/.exec(pulled) ?? []
  if (!date) return `Data from ${pulled}`
  const time = clockLabel(Number(hour), Number(minute))
  if (date === localToday(now)) return `Data from ${time} today`
  const day = atNoon(date)
  const year = day.getFullYear() === now.getFullYear() ? undefined : 'numeric'
  return `Data from ${day.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year })}, ${time}`
}

// "7:25 AM", "Yesterday 7:25 AM", "Dec 20, 7:25 AM".
export function pastWords(iso: string, now: Date): string {
  const at = new Date(iso)
  const time = clockTime(at)
  if (localToday(at) === localToday(now)) return time
  const day = dayWord(at, now)
  return day === 'yesterday' ? `Yesterday ${time}` : `${day}, ${time}`
}

export function decisionCountWords(count: number): string {
  if (count === 0) return 'Nothing needs you now.'
  return count === 1 ? '1 decision needs you.' : `${count} decisions need you.`
}
