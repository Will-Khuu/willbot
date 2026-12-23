import { z } from 'zod'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/

export const EVERY_HOURS = [1, 2, 3, 4, 6, 8, 12] as const
export const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const

const TimeSchema = z.string().regex(TIME, 'Use a time from 00:00 to 23:59.')

// time is 'HH:MM' in the server's local time; day 0 is Sunday.
export const ScheduleSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('daily'), time: TimeSchema }),
  z.object({ kind: z.literal('weekdays'), time: TimeSchema }),
  z.object({ kind: z.literal('weekly'), day: z.literal([0, 1, 2, 3, 4, 5, 6]), time: TimeSchema }),
  z.object({ kind: z.literal('every'), hours: z.literal(EVERY_HOURS) }),
])
export type Schedule = z.infer<typeof ScheduleSchema>

// One of each kind, for teaching the shape to the model.
export const SCHEDULE_EXAMPLES = [
  { kind: 'daily', time: '00:00' },
  { kind: 'weekdays', time: '09:00' },
  { kind: 'weekly', day: 1, time: '08:30' },
  { kind: 'every', hours: 2 },
] as const satisfies readonly Schedule[]

export const PrecheckSchema = z.object({
  command: z.string().trim().min(1, 'Enter a command.').max(500, 'Keep the command under 500 characters.'),
  timeoutSec: z.number().int().min(5).max(120).default(30),
  mode: z.enum(['gate', 'watch']).default('gate').describe(
    'gate runs whenever the command exits 0; watch runs only when the command\'s standard output changed since ' +
    'the last check, and you get just the new lines. A watch turns itself off after 5 runs in a row without ' +
    "the user replying. In watch mode the exit code doesn't matter; only the output is compared.",
  ),
})
export type Precheck = z.infer<typeof PrecheckSchema>

// What the user sets; the rest of a Routine is bookkeeping.
export const RoutineInputSchema = z.object({
  name: z.string().trim().min(1, 'Name is required.').max(60, 'Keep the name under 60 characters.'),
  prompt: z.string().trim().min(1, 'Say what it should do.').max(4000, 'Keep it under 4,000 characters.'),
  schedule: ScheduleSchema,
  precheck: PrecheckSchema.nullable().default(null),
})
export type RoutineInput = z.infer<typeof RoutineInputSchema>

export const RoutinePatchSchema = RoutineInputSchema.partial().extend({
  enabled: z.boolean().optional(),
  precheck: PrecheckSchema.nullable().optional(),
})
export type RoutinePatch = z.infer<typeof RoutinePatchSchema>

export const OUTCOMES = [
  'ran', 'skipped_paused', 'skipped_limit', 'skipped_busy', 'skipped_billing', 'skipped_precheck',
  'precheck_failed', 'skipped_unchanged', 'skipped_decision', 'missed',
  'all_well', 'check_incomplete',
] as const
export type Outcome = (typeof OUTCOMES)[number]

export const RoutineRunSchema = z.object({
  at: z.string(),
  outcome: z.enum(OUTCOMES),
  manual: z.boolean(),
  detail: z.string().nullable(),
})
export type RoutineRun = z.infer<typeof RoutineRunSchema>
export const RUN_HISTORY_MAX = 20
export const RunHistoryFileSchema = z.record(z.string(), z.array(RoutineRunSchema))

export function appendRun(history: RoutineRun[], run: RoutineRun): RoutineRun[] {
  return [run, ...history].slice(0, RUN_HISTORY_MAX)
}

export const RoutineSchema = z.object({
  id: z.string(),
  botId: z.string(),
  name: z.string(),
  prompt: z.string(),
  schedule: ScheduleSchema,
  precheck: PrecheckSchema.nullable().default(null),
  // A check will-bot runs itself first. Only what it finds is sent. Set by
  // will-bot alone, so it is in neither the input nor the patch.
  check: z.literal('team-health').nullable().default(null),
  watchFires: z.number().int().min(0).default(0),
  enabled: z.boolean(),
  createdAt: z.string(),
  lastRunAt: z.string().nullable(),
  // null exactly when the routine is off.
  nextRunAt: z.string().nullable(),
  lastOutcome: z.enum(OUTCOMES).nullable(),
})
export type Routine = z.infer<typeof RoutineSchema>
export const RoutinesFileSchema = z.array(RoutineSchema)

export const WATCH_CAP_REASON =
  'Turned off after 5 runs in a row with no reply from you. Turn it back on to keep watching.'

export type WatchChange = { text: string; kind: 'added' | 'full' | 'hidden' }

export function newSinceLastCheck(previous: string, next: string): WatchChange {
  if (!next.includes('\n')) return { text: next, kind: 'full' }
  const lines = (text: string) => {
    const result = text.split('\n')
    if (result.at(-1) === '') result.pop()
    return result
  }
  const counts = new Map<string, number>()
  for (const line of lines(previous)) counts.set(line, (counts.get(line) ?? 0) + 1)
  const added = lines(next).filter((line) => {
    const count = counts.get(line) ?? 0
    if (count === 0) return true
    counts.set(line, count - 1)
    return false
  })
  return added.length ? { text: added.join('\n'), kind: 'added' } : { text: next, kind: 'full' }
}

function clock(time: string): [hour: number, minute: number] {
  if (!TIME.test(time)) throw new RangeError(`Invalid time "${time}"; expected HH:MM from 00:00 to 23:59.`)
  return [Number(time.slice(0, 2)), Number(time.slice(3))]
}

function runsOn(schedule: Exclude<Schedule, { kind: 'every' }>, weekday: number): boolean {
  if (schedule.kind === 'daily') return true
  if (schedule.kind === 'weekdays') return weekday >= 1 && weekday <= 5
  return weekday === schedule.day
}

// The first run strictly after `from`. Days are stepped by calendar date, not
// by 24 hours, so a run keeps its wall-clock time across DST changes. A time
// the spring-forward gap skips runs at the shifted time (2:30 becomes 3:30).
export function nextRun(schedule: Schedule, from: Date): Date {
  if (Number.isNaN(from.getTime())) throw new RangeError('Invalid start date.')
  if (schedule.kind === 'every') {
    if (!(EVERY_HOURS as readonly number[]).includes(schedule.hours)) throw new RangeError(`Invalid interval ${schedule.hours}.`)
    return new Date(from.getTime() + schedule.hours * HOUR_MS)
  }
  if (schedule.kind === 'weekly' && !(Number.isInteger(schedule.day) && schedule.day >= 0 && schedule.day <= 6)) {
    throw new RangeError(`Invalid weekday ${schedule.day}.`)
  }
  const [hour, minute] = clock(schedule.time)
  for (let k = 0; k <= 7; k++) {
    const at = new Date(from.getFullYear(), from.getMonth(), from.getDate() + k, hour, minute)
    if (at > from && runsOn(schedule, at.getDay())) return at
  }
  throw new RangeError('No run within a week.')
}

export function clockLabel(hour: number, minute: number): string {
  const h = hour % 12 || 12
  const suffix = hour < 12 ? 'AM' : 'PM'
  return minute ? `${h}:${String(minute).padStart(2, '0')} ${suffix}` : `${h} ${suffix}`
}

export function describe(schedule: Schedule): string {
  if (schedule.kind === 'every') return schedule.hours === 1 ? 'Every hour' : `Every ${schedule.hours} hours`
  const at = clockLabel(...clock(schedule.time))
  if (schedule.kind === 'daily') return `Daily ${at}`
  if (schedule.kind === 'weekdays') return `Weekdays ${at}`
  return `${DAY_NAMES[schedule.day]} ${at}`
}

const PLURAL_DAYS = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'] as const

function clockWords(hour: number, minute: number): string {
  return `${hour % 12 || 12}:${String(minute).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`
}

// "Every day at 8:00 AM", "Weekdays at 6:00 PM", "Mondays at 9:30 AM", "Every 2 hours".
export function scheduleWords(schedule: Schedule): string {
  if (schedule.kind === 'every') return describe(schedule)
  const at = clockWords(...clock(schedule.time))
  if (schedule.kind === 'daily') return `Every day at ${at}`
  if (schedule.kind === 'weekdays') return `Weekdays at ${at}`
  return `${PLURAL_DAYS[schedule.day]} at ${at}`
}

// 'today', 'tomorrow', or the short weekday within a week, else the date.
export function dayWord(at: Date, now: Date): string {
  const days = Math.round(
    (new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime() -
      new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) /
      DAY_MS,
  )
  if (days === 0) return 'today'
  if (days === -1) return 'yesterday'
  if (days === 1) return 'tomorrow'
  if (days > 1 && days < 7) return DAY_NAMES[at.getDay()]!
  return at.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

// "tomorrow 12:00 AM", "today 6:30 PM", "Mon 9:00 AM".
export function runWords(at: Date, now: Date): string {
  return `${dayWord(at, now)} ${clockWords(at.getHours(), at.getMinutes())}`
}

// "Evening summary 6 PM", or "Weekly plan Mon 8 AM" when not today.
export function nextLabel(routine: Routine, now: Date): string | null {
  if (!routine.nextRunAt) return null
  const at = new Date(routine.nextRunAt)
  const day = dayWord(at, now)
  const time = clockLabel(at.getHours(), at.getMinutes())
  return `${routine.name} ${day === 'today' ? '' : `${day} `}${time}`
}

// The enabled routine that runs first.
export function soonest(routines: Routine[]): Routine | null {
  let best: Routine | null = null
  for (const r of routines) if (r.nextRunAt && (!best || r.nextRunAt < best.nextRunAt!)) best = r
  return best
}

// A built-in check can run late, so it alone doesn't keep the computer awake.
export function keepsAwake(routines: readonly Routine[]): boolean {
  return routines.some((r) => r.enabled && !r.check)
}

export function due(routines: Routine[], now: Date): Routine[] {
  return routines.filter((r) => r.enabled && r.nextRunAt !== null && Date.parse(r.nextRunAt) <= now.getTime())
}

const LATE_NOTICE_MS = 10 * 60 * 1000

export type Blockers = {
  billing: boolean
  paused: boolean
  limited: boolean
  busy: boolean
  pendingCard?: boolean
}

export function outcomeFor(b: Blockers): Outcome {
  if (b.billing) return 'skipped_billing'
  if (b.paused) return 'skipped_paused'
  if (b.limited) return 'skipped_limit'
  if (b.pendingCard) return 'skipped_decision'
  if (b.busy) return 'skipped_busy'
  return 'ran'
}

// A run the server slept through still happens if it is under 2 hours late.
// A run that came due while will-bot was closed or the Mac slept still runs,
// once, when will-bot is next up; `upcoming` then skips the rest of the backlog.
export function scheduledOutcome(_routine: Routine, _now: Date, blockers: Blockers): Outcome {
  return outcomeFor(blockers)
}

// How late a scheduled run is, worth telling the employee about; null if on time.
export function lateBy(routine: Routine, now: Date): number | null {
  if (routine.nextRunAt === null) return null
  const late = now.getTime() - Date.parse(routine.nextRunAt)
  return late >= LATE_NOTICE_MS ? late : null
}

// 'every' counts from the last run, or from creation. Whatever the anchor, the
// result is after now, so a backlog never builds up.
export function upcoming(routine: Routine, now: Date): string | null {
  if (!routine.enabled) return null
  const anchor = routine.schedule.kind === 'every' ? new Date(routine.lastRunAt ?? routine.createdAt) : now
  let next = nextRun(routine.schedule, anchor)
  if (next <= now) next = nextRun(routine.schedule, now)
  return next.toISOString()
}

// A manual run keeps nextRunAt as it was.
export function record(routine: Routine, outcome: Outcome, now: Date, manual = false): Routine {
  const next = recordOutcome(routine, outcome, now)
  return manual ? next : { ...next, nextRunAt: upcoming(next, now) }
}

export function recordOutcome(routine: Routine, outcome: Outcome, now: Date): Routine {
  return {
    ...routine,
    lastOutcome: outcome,
    lastRunAt: outcome === 'ran' ? now.toISOString() : routine.lastRunAt,
  }
}

export const OUTCOME_TEXT: Record<Exclude<Outcome, 'ran'>, string> = {
  skipped_paused: 'Skipped: you had taken over',
  skipped_limit: 'Skipped: plan limit reached',
  skipped_busy: 'Skipped: it was working for the Chief',
  skipped_decision: 'Skipped: waiting for your answer on a card',
  skipped_billing: 'Skipped: an API key was set',
  skipped_precheck: 'Skipped: precheck said nothing to do',
  precheck_failed: "Skipped: the precheck couldn't run",
  skipped_unchanged: 'Skipped: nothing new since the last check',
  // Kept for routines recorded before late runs started catching up.
  missed: 'Missed while will-bot was closed',
  all_well: 'All well: nothing to report',
  check_incomplete: "Nothing to report, but part of the check couldn't run",
}

export function newRoutine(id: string, botId: string, input: RoutineInput, now: Date, enabled = true): Routine {
  const base: Routine = {
    id,
    botId,
    name: input.name,
    prompt: input.prompt,
    schedule: input.schedule,
    precheck: input.precheck,
    check: null,
    watchFires: 0,
    enabled,
    createdAt: now.toISOString(),
    lastRunAt: null,
    nextRunAt: null,
    lastOutcome: null,
  }
  return { ...base, nextRunAt: upcoming(base, now) }
}

function sameSchedule(a: Schedule, b: Schedule): boolean {
  switch (a.kind) {
    case 'every':
      return b.kind === 'every' && a.hours === b.hours
    case 'weekly': {
      const matches = b.kind === 'weekly' && a.day === b.day && a.time === b.time
      return matches
    }
    case 'daily':
    case 'weekdays':
      return b.kind === a.kind && a.time === b.time
  }
}

// Only the user's own turn-on resets the watch cap, so an employee can't reset it by pausing and resuming.
export function patchRoutine(routine: Routine, patch: RoutinePatch, now: Date, byUser = false): Routine {
  const turningOn = patch.enabled === true && !routine.enabled
  const merged = { ...routine, ...patch, watchFires: turningOn && byUser ? 0 : routine.watchFires }
  const reschedule = merged.enabled !== routine.enabled || !sameSchedule(merged.schedule, routine.schedule)
  return { ...merged, nextRunAt: reschedule ? upcoming(merged, now) : routine.nextRunAt }
}

// An employee manages its own routines; the Chief also manages its team's.
export function mayManage(ownerId: string, team: ReadonlySet<string>, botId: string): boolean {
  return botId === ownerId || team.has(botId)
}
