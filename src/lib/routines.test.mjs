import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { registerHooks } from 'node:module'
import { after, test } from 'node:test'

// Fixed zone with DST; node --test runs each file in its own process.
process.env.TZ = 'America/New_York'

const {
  appendRun,
  dayWord,
  describe,
  scheduleWords,
  due,
  mayManage,
  newRoutine,
  nextLabel,
  nextRun,
  outcomeFor,
  patchRoutine,
  record,
  runWords,
  scheduledOutcome,
  lateBy,
  soonest,
  upcoming,
  RoutineInputSchema,
  RoutinePatchSchema,
  ScheduleSchema,
  SCHEDULE_EXAMPLES,
  RUN_HISTORY_MAX,
} = await import('./routines.ts')

const HOUR = 3600_000
const local = (y, mo, d, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi)
const parts = (date) => [date.getFullYear(), date.getMonth() + 1, date.getDate(), date.getHours(), date.getMinutes()]
const clear = { billing: false, paused: false, limited: false, busy: false }

function routine(over = {}) {
  return {
    id: 'r1',
    botId: 'research',
    name: 'Evening summary',
    prompt: 'Summarize today.',
    schedule: { kind: 'daily', time: '18:00' },
    enabled: true,
    createdAt: local(2026, 11, 1, 9).toISOString(),
    lastRunAt: null,
    nextRunAt: local(2026, 11, 18, 18).toISOString(),
    lastOutcome: null,
    ...over,
  }
}

test('daily runs later today, or tomorrow once the time has passed', () => {
  const daily = { kind: 'daily', time: '18:00' }
  assert.deepEqual(parts(nextRun(daily, local(2026, 11, 18, 10))), [2026, 11, 18, 18, 0])
  assert.deepEqual(parts(nextRun(daily, local(2026, 11, 18, 18))), [2026, 11, 19, 18, 0])
  assert.deepEqual(parts(nextRun(daily, local(2026, 11, 30, 19))), [2026, 12, 1, 18, 0])
})

test('spring forward keeps the wall-clock time on a 23-hour day', () => {
  const daily = { kind: 'daily', time: '09:00' }
  const before = nextRun(daily, local(2026, 3, 7, 8))
  const after = nextRun(daily, before)
  assert.deepEqual(parts(after), [2026, 3, 8, 9, 0])
  assert.equal(after - before, 23 * HOUR)
})

test('a time inside the spring-forward gap runs at the shifted time, once', () => {
  const daily = { kind: 'daily', time: '02:30' }
  const gap = nextRun(daily, local(2026, 3, 7, 3))
  assert.deepEqual(parts(gap), [2026, 3, 8, 3, 30])
  assert.deepEqual(parts(nextRun(daily, gap)), [2026, 3, 9, 2, 30])
})

test('fall back keeps the wall-clock time on a 25-hour day', () => {
  const daily = { kind: 'daily', time: '09:00' }
  const before = nextRun(daily, local(2026, 10, 31, 8))
  const after = nextRun(daily, before)
  assert.deepEqual(parts(after), [2026, 11, 1, 9, 0])
  assert.equal(after - before, 25 * HOUR)
})

test('a repeated fall-back time runs once, at its first occurrence', () => {
  const daily = { kind: 'daily', time: '01:30' }
  const first = nextRun(daily, local(2026, 11, 1, 0))
  assert.equal(first.toISOString(), '2026-11-01T05:30:00.000Z')
  const second = new Date(first.getTime() + HOUR)
  assert.deepEqual(parts(second), [2026, 11, 1, 1, 30])
  assert.deepEqual(parts(nextRun(daily, first)), [2026, 11, 2, 1, 30])
  assert.deepEqual(parts(nextRun(daily, second)), [2026, 11, 2, 1, 30])
})

test('weekdays skip the weekend', () => {
  const weekdays = { kind: 'weekdays', time: '09:00' }
  assert.deepEqual(parts(nextRun(weekdays, local(2026, 11, 20, 10))), [2026, 11, 23, 9, 0])
  assert.deepEqual(parts(nextRun(weekdays, local(2026, 11, 21, 8))), [2026, 11, 23, 9, 0])
  assert.deepEqual(parts(nextRun(weekdays, local(2026, 11, 23, 8))), [2026, 11, 23, 9, 0])
})

test('weekly wraps to next week and across the year', () => {
  const monday = { kind: 'weekly', day: 1, time: '08:00' }
  assert.deepEqual(parts(nextRun(monday, local(2026, 11, 23, 7))), [2026, 11, 23, 8, 0])
  assert.deepEqual(parts(nextRun(monday, local(2026, 11, 23, 8))), [2026, 11, 30, 8, 0])
  assert.deepEqual(parts(nextRun(monday, local(2026, 11, 28, 12))), [2026, 11, 30, 8, 0])
  const friday = { kind: 'weekly', day: 5, time: '17:00' }
  assert.deepEqual(parts(nextRun(friday, local(2026, 12, 31, 9))), [2027, 1, 1, 17, 0])
})

test('every N hours counts elapsed time, DST included', () => {
  assert.equal(nextRun({ kind: 'every', hours: 2 }, local(2026, 11, 18, 10)) - local(2026, 11, 18, 10), 2 * HOUR)
  const across = nextRun({ kind: 'every', hours: 1 }, local(2026, 3, 8, 1, 30))
  assert.deepEqual(parts(across), [2026, 3, 8, 3, 30])
})

test('invalid input throws, and the schema rejects it', () => {
  const from = local(2026, 11, 18, 10)
  for (const time of ['24:00', '9:00', '12:60', 'noon', '']) {
    assert.throws(() => nextRun({ kind: 'daily', time }, from), RangeError, time)
    assert.equal(ScheduleSchema.safeParse({ kind: 'daily', time }).success, false, time)
  }
  assert.throws(() => nextRun({ kind: 'every', hours: 5 }, from), RangeError)
  assert.throws(() => nextRun({ kind: 'weekly', day: 7, time: '08:00' }, from), RangeError)
  assert.throws(() => nextRun({ kind: 'daily', time: '08:00' }, new Date('nope')), RangeError)
  assert.equal(ScheduleSchema.safeParse({ kind: 'every', hours: 5 }).success, false)
  assert.equal(ScheduleSchema.safeParse({ kind: 'weekly', day: 7, time: '08:00' }).success, false)
  assert.equal(ScheduleSchema.safeParse({ kind: 'weekly', day: 0, time: '23:59' }).success, true)
  assert.equal(ScheduleSchema.safeParse({ kind: 'daily', time: '00:00' }).success, true)
})

test('scheduleWords spells the schedule out', () => {
  assert.equal(scheduleWords({ kind: 'daily', time: '08:00' }), 'Every day at 8:00 AM')
  assert.equal(scheduleWords({ kind: 'weekdays', time: '18:00' }), 'Weekdays at 6:00 PM')
  assert.equal(scheduleWords({ kind: 'weekly', day: 1, time: '00:30' }), 'Mondays at 12:30 AM')
  assert.equal(scheduleWords({ kind: 'every', hours: 2 }), 'Every 2 hours')
})

test('describe uses the mockup wording', () => {
  assert.equal(describe({ kind: 'daily', time: '18:00' }), 'Daily 6 PM')
  assert.equal(describe({ kind: 'weekdays', time: '09:00' }), 'Weekdays 9 AM')
  assert.equal(describe({ kind: 'weekly', day: 1, time: '08:00' }), 'Mon 8 AM')
  assert.equal(describe({ kind: 'every', hours: 2 }), 'Every 2 hours')
  assert.equal(describe({ kind: 'every', hours: 1 }), 'Every hour')
  assert.equal(describe({ kind: 'daily', time: '18:30' }), 'Daily 6:30 PM')
  assert.equal(describe({ kind: 'daily', time: '00:00' }), 'Daily 12 AM')
  assert.equal(describe({ kind: 'weekly', day: 0, time: '12:05' }), 'Sun 12:05 PM')
})

test('due picks enabled routines whose time has come', () => {
  const now = local(2026, 11, 18, 18)
  const list = [
    routine({ id: 'now' }),
    routine({ id: 'past', nextRunAt: local(2026, 11, 18, 12).toISOString() }),
    routine({ id: 'future', nextRunAt: local(2026, 11, 18, 18, 1).toISOString() }),
    routine({ id: 'off', enabled: false, nextRunAt: null }),
    routine({ id: 'offStale', enabled: false }),
  ]
  assert.deepEqual(
    due(list, now).map((r) => r.id),
    ['now', 'past'],
  )
})

test('a late run still runs once, and only blockers skip it', () => {
  const r = routine()
  const at = Date.parse(r.nextRunAt)
  assert.equal(scheduledOutcome(r, new Date(at + 3 * HOUR), clear), 'ran')
  assert.equal(scheduledOutcome(r, new Date(at + 3 * HOUR), { ...clear, paused: true }), 'skipped_paused')
  assert.equal(lateBy(r, new Date(at + 60_000)), null)
  assert.equal(lateBy(r, new Date(at + 3 * HOUR)), 3 * HOUR)
})

test('blockers decide the outcome', () => {
  assert.equal(outcomeFor(clear), 'ran')
  assert.equal(outcomeFor({ ...clear, paused: true }), 'skipped_paused')
  assert.equal(outcomeFor({ ...clear, limited: true }), 'skipped_limit')
  assert.equal(outcomeFor({ ...clear, busy: true }), 'skipped_busy')
  assert.equal(outcomeFor({ ...clear, billing: true }), 'skipped_billing')
  assert.equal(outcomeFor({ billing: false, paused: true, limited: true, busy: true }), 'skipped_paused')
})

test('a ran routine records the run and moves to the next day', () => {
  const now = new Date(Date.parse(routine().nextRunAt) + 20_000)
  const next = record(routine(), 'ran', now)
  assert.equal(next.lastOutcome, 'ran')
  assert.equal(next.lastRunAt, now.toISOString())
  assert.deepEqual(parts(new Date(next.nextRunAt)), [2026, 11, 19, 18, 0])
})

test('a skip advances without touching lastRunAt', () => {
  const r = routine({ lastRunAt: local(2026, 11, 17, 18).toISOString() })
  const next = record(r, 'skipped_busy', local(2026, 11, 18, 18))
  assert.equal(next.lastOutcome, 'skipped_busy')
  assert.equal(next.lastRunAt, r.lastRunAt)
  assert.deepEqual(parts(new Date(next.nextRunAt)), [2026, 11, 19, 18, 0])
})

test('a backlog of days runs once, then waits for the next scheduled time', () => {
  let list = [routine({ nextRunAt: local(2026, 11, 15, 18).toISOString() })]
  const now = local(2026, 11, 18, 20)
  const first = due(list, now)
  assert.equal(first.length, 1)
  assert.equal(scheduledOutcome(first[0], now, clear), 'ran')
  list = [record(first[0], 'ran', now)]
  assert.equal(list[0].lastRunAt, now.toISOString())
  assert.deepEqual(parts(new Date(list[0].nextRunAt)), [2026, 11, 19, 18, 0])
  assert.equal(due(list, now).length, 0)
  assert.equal(due(list, new Date(now.getTime() + 30_000)).length, 0)
})

test('a manual run keeps the schedule', () => {
  const r = routine()
  const next = record(r, 'ran', local(2026, 11, 18, 11), true)
  assert.equal(next.nextRunAt, r.nextRunAt)
  assert.equal(next.lastOutcome, 'ran')
})

test('every N hours counts from the last run, or from creation', () => {
  const every = { kind: 'every', hours: 2 }
  const created = routine({ schedule: every, createdAt: local(2026, 11, 18, 9).toISOString() })
  assert.deepEqual(parts(new Date(upcoming(created, local(2026, 11, 18, 10)))), [2026, 11, 18, 11, 0])
  const ran = { ...created, lastRunAt: local(2026, 11, 18, 10, 30).toISOString() }
  assert.deepEqual(parts(new Date(upcoming(ran, local(2026, 11, 18, 11)))), [2026, 11, 18, 12, 30])
  const stale = { ...created, lastRunAt: local(2026, 11, 17, 10).toISOString() }
  assert.deepEqual(parts(new Date(upcoming(stale, local(2026, 11, 18, 11)))), [2026, 11, 18, 13, 0])
  assert.equal(upcoming({ ...created, enabled: false }, local(2026, 11, 18, 10)), null)
})

test('labels name the day only when it is not today', () => {
  const now = local(2026, 11, 18, 10)
  assert.equal(dayWord(local(2026, 11, 18, 23), now), 'today')
  assert.equal(dayWord(local(2026, 11, 19, 1), now), 'tomorrow')
  assert.equal(dayWord(local(2026, 11, 23, 8), now), 'Mon')
  assert.equal(nextLabel(routine(), now), 'Evening summary 6 PM')
  assert.equal(nextLabel(routine({ name: 'Weekly plan', nextRunAt: local(2026, 11, 23, 8).toISOString() }), now), 'Weekly plan Mon 8 AM')
  assert.equal(nextLabel(routine({ nextRunAt: null }), now), null)
})

test('past runs on the previous calendar day say yesterday', () => {
  const now = local(2026, 11, 18, 10)
  const at = local(2026, 11, 17, 18)
  assert.equal(dayWord(at, now), 'yesterday')
  assert.equal(runWords(at, now), 'yesterday 6:00 PM')
})

test('soonest ignores routines that are off', () => {
  const a = routine({ id: 'a', nextRunAt: local(2026, 11, 19, 8).toISOString() })
  const b = routine({ id: 'b' })
  const off = routine({ id: 'off', enabled: false, nextRunAt: null })
  assert.equal(soonest([a, off, b]).id, 'b')
  assert.equal(soonest([off]), null)
})

test('every schedule example the tools teach parses, and daily 12 AM is the first', () => {
  for (const example of SCHEDULE_EXAMPLES) assert.equal(ScheduleSchema.safeParse(example).success, true, JSON.stringify(example))
  assert.deepEqual(SCHEDULE_EXAMPLES[0], { kind: 'daily', time: '00:00' })
  assert.equal(scheduleWords(SCHEDULE_EXAMPLES[0]), 'Every day at 12:00 AM')
  assert.deepEqual(new Set(SCHEDULE_EXAMPLES.map((s) => s.kind)), new Set(['daily', 'weekdays', 'weekly', 'every']))
})

test('a tool-shaped create input parses like the API body', () => {
  const input = { name: ' Nightly sync ', prompt: 'Sync the tracker.', schedule: { kind: 'daily', time: '00:00' } }
  assert.equal(RoutineInputSchema.parse(input).name, 'Nightly sync')
  assert.equal(RoutineInputSchema.safeParse({ ...input, schedule: { kind: 'daily', time: '24:00' } }).success, false)
  assert.equal(RoutinePatchSchema.safeParse({ enabled: false }).success, true)
  assert.equal(RoutinePatchSchema.strict().safeParse({ botId: 'other' }).success, false)
})

test('newRoutine is enabled with its first run after now', () => {
  const now = local(2026, 11, 18, 10)
  const r = newRoutine('r9', 'research', { name: 'Nightly', prompt: 'Go.', schedule: { kind: 'daily', time: '00:00' } }, now)
  assert.equal(r.enabled, true)
  assert.equal(r.lastRunAt, null)
  assert.equal(r.createdAt, now.toISOString())
  assert.deepEqual(parts(new Date(r.nextRunAt)), [2026, 11, 19, 0, 0])
  assert.equal(runWords(new Date(r.nextRunAt), now), 'tomorrow 12:00 AM')
})

test('newRoutine can start off without a scheduled run', () => {
  const now = local(2026, 11, 18, 10)
  const input = { name: 'Nightly', prompt: 'Go.', schedule: { kind: 'daily', time: '00:00' } }
  const r = newRoutine('r9', 'research', input, now, false)
  assert.equal(r.enabled, false)
  assert.equal(r.nextRunAt, null)
  assert.equal(r.lastRunAt, null)
  assert.equal(r.createdAt, now.toISOString())
  assert.deepEqual(due([r], local(2026, 11, 20, 10)), [])
})

test('newRoutine keeps only the routine fields of its input', () => {
  const input = { botId: 'other', name: 'N', prompt: 'P', schedule: { kind: 'every', hours: 2 } }
  assert.equal(newRoutine('r9', 'research', input, local(2026, 11, 18, 10)).botId, 'research')
})

test('patchRoutine recomputes the next run, and turning off clears it', () => {
  const now = local(2026, 11, 18, 10)
  const moved = patchRoutine(routine(), { schedule: { kind: 'daily', time: '12:30' } }, now)
  assert.deepEqual(parts(new Date(moved.nextRunAt)), [2026, 11, 18, 12, 30])
  const off = patchRoutine(routine(), { enabled: false }, now)
  assert.equal(off.nextRunAt, null)
  assert.equal(patchRoutine(off, { enabled: true }, now).nextRunAt, local(2026, 11, 18, 18).toISOString())
  assert.equal(patchRoutine(routine(), { name: 'Renamed' }, now).prompt, 'Summarize today.')
})

test('an employee manages its own routines; the Chief also manages its team', () => {
  const none = new Set()
  assert.equal(mayManage('research', none, 'research'), true)
  assert.equal(mayManage('research', none, 'job-hunt'), false)
  assert.equal(mayManage('research', none, 'chief'), false)
  const team = new Set(['research', 'job-hunt'])
  assert.equal(mayManage('chief', team, 'chief'), true)
  assert.equal(mayManage('chief', team, 'job-hunt'), true)
  assert.equal(mayManage('chief', team, 'outsider'), false)
})

test('appendRun prepends, caps at twenty, and leaves its input alone', () => {
  const history = Array.from({ length: RUN_HISTORY_MAX }, (_, i) => ({
    at: new Date(i * HOUR).toISOString(), outcome: 'ran', manual: false, detail: null,
  }))
  const before = structuredClone(history)
  const run = { at: new Date(30 * HOUR).toISOString(), outcome: 'skipped_busy', manual: true, detail: null }
  const next = appendRun(history, run)
  assert.equal(RUN_HISTORY_MAX, 20)
  assert.deepEqual(next, [run, ...before.slice(0, 19)])
  assert.deepEqual(history, before)
  assert.deepEqual(appendRun([], run), [run])
})

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-routine-history-'))
const originalCwd = process.cwd()
const delivered = []
const billed = new Set()
globalThis.__willbotRoutineHistoryTest = {
  billed,
  save: () => {},
  sendMessage: (bot) => delivered.push({
    botId: bot.id,
    routines: store.readRoutines(),
    history: JSON.parse(fs.readFileSync(path.join(dataRoot, 'data/routine-runs.json'), 'utf8')),
  }),
}
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === new URL('./scheduler.ts', import.meta.url).href) {
      const source = specifier === './agent'
        ? 'export const save = (...args) => globalThis.__willbotRoutineHistoryTest.save(...args); export const sendMessage = (...args) => globalThis.__willbotRoutineHistoryTest.sendMessage(...args)'
        : specifier === './env'
          ? 'export const billingOverride = async (folder) => globalThis.__willbotRoutineHistoryTest.billed.has(folder)'
          : null
      if (source) return { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true }
    }
    if (context.parentURL?.startsWith(new URL('./', import.meta.url).href) && /^\.\.?\/[^.]+$/.test(specifier)) {
      return nextResolve(`${specifier}.ts`, context)
    }
    return nextResolve(specifier, context)
  },
})
process.chdir(dataRoot)
let store, scheduler, runtime, initialSession
try {
  store = await import('./store.ts')
  scheduler = await import('./scheduler.ts')
  runtime = (await import('./runtime.ts')).rt
  initialSession = (await import('./session.ts')).initialSession
} finally {
  process.chdir(originalCwd)
  hooks.deregister()
}
after(() => {
  delete globalThis.__willbotRoutineHistoryTest
  fs.rmSync(dataRoot, { recursive: true, force: true })
})

test('scheduler and store persist routine history separately and clean it up', async (t) => {
  const now = local(2026, 11, 18, 18)
  const input = { name: 'Summary', prompt: 'Summarize.', schedule: { kind: 'daily', time: '18:00' } }
  const createDue = (botId = 'research') => store.createRoutine(botId, input, local(2026, 11, 18, 17))
  const expected = (outcome, manual = false, at = now) => ({ at: at.toISOString(), outcome, manual, detail: null })

  await t.test('a due tick records once before delivery and does not store runs on routines', async () => {
    assert.deepEqual(store.readRunHistory('unknown'), [])
    const r = createDue()
    await scheduler.tick(now)
    assert.deepEqual(store.readRunHistory(r.id), [expected('ran')])
    assert.deepEqual(delivered[0].history[r.id], [expected('ran')])
    const updated = delivered[0].routines.find((x) => x.id === r.id)
    assert.equal(updated.lastOutcome, 'ran')
    assert.ok(Date.parse(updated.nextRunAt) > now.getTime())
    const persisted = JSON.parse(fs.readFileSync(path.join(dataRoot, 'data/routines.json'), 'utf8'))
    assert.ok(persisted.every((r) => !('runs' in r)))
    await scheduler.tick(now)
    assert.equal(delivered.length, 1)
    assert.deepEqual(store.readRunHistory(r.id), [expected('ran')])
    store.deleteRoutine(r.id)
  })

  await t.test('Run now marks manual runs and preserves the next scheduled run', async () => {
    const r = createDue()
    const manualAt = local(2026, 11, 18, 17, 30)
    const updated = await scheduler.runNow(r.id, manualAt)
    assert.deepEqual(store.readRunHistory(r.id), [expected('ran', true, manualAt)])
    assert.equal(updated.nextRunAt, r.nextRunAt)
    await scheduler.tick(now)
    assert.deepEqual(store.readRunHistory(r.id), [expected('ran'), expected('ran', true, manualAt)])
    store.deleteRoutine(r.id)
    assert.deepEqual(store.readRunHistory(r.id), [])
    assert.equal(r.id in JSON.parse(fs.readFileSync(path.join(dataRoot, 'data/routine-runs.json'), 'utf8')), false)
  })

  for (const outcome of ['skipped_paused', 'skipped_limit', 'skipped_busy', 'skipped_billing']) {
    await t.test(`${outcome} is recorded for scheduled and manual runs`, async () => {
      const r = createDue()
      const bot = store.getBot(r.botId)
      if (outcome === 'skipped_paused') store.updateBot(bot.id, { paused: true })
      if (outcome === 'skipped_limit') runtime.usage = {
        windows: [{ kind: 'five_hour', status: 'rejected', utilization: 1, resetsAt: now.getTime() / 1000 + 3600 }],
        seenAt: now.toISOString(),
      }
      if (outcome === 'skipped_busy') runtime.sessions.set('chief', {
        state: { ...initialSession, delegated: new Map([['task', bot.id]]) },
      })
      if (outcome === 'skipped_billing') billed.add(bot.folder)
      const before = delivered.length
      try {
        await scheduler.tick(now)
        const updated = await scheduler.runNow(r.id, now)
        assert.deepEqual(store.readRunHistory(r.id), [expected(outcome, true), expected(outcome)])
        assert.equal(updated.lastOutcome, outcome)
        assert.equal(updated.lastRunAt, null)
        assert.equal(delivered.length, before)
        assert.ok(Date.parse(updated.nextRunAt) > now.getTime())
      } finally {
        store.updateBot(bot.id, { paused: false })
        runtime.usage = null
        runtime.sessions.clear()
        billed.clear()
        store.deleteRoutine(r.id)
      }
    })
  }

  for (const [label, contents] of [['bad JSON', '{'], ['wrong shape', '{"r1":[{"outcome":"ran"}]}']]) {
    await t.test(`${label} does not block reads, Run now, a due tick, or deletion`, async (t) => {
      const errors = t.mock.method(console, 'error', () => {})
      const r = createDue()
      const file = path.join(dataRoot, 'data/routine-runs.json')
      fs.writeFileSync(file, contents)
      const history = store.readAllRunHistory()
      const response = store.readRoutines().map((r) => ({ ...r, runs: history[r.id] ?? [] }))
      assert.deepEqual(response.find((x) => x.id === r.id).runs, [])
      assert.equal(errors.mock.callCount(), 1)
      assert.deepEqual(store.readRunHistory(r.id), [])
      assert.equal(errors.mock.callCount(), 2)

      const manualAt = local(2026, 11, 18, 17, 30)
      const before = delivered.length
      const manual = await scheduler.runNow(r.id, manualAt)
      assert.equal(manual.lastRunAt, manualAt.toISOString())
      assert.equal(manual.nextRunAt, r.nextRunAt)
      assert.deepEqual(store.readRunHistory(r.id), [expected('ran', true, manualAt)])
      assert.equal(delivered.length, before + 1)
      assert.equal(errors.mock.callCount(), 3)

      fs.writeFileSync(file, contents)
      await scheduler.tick(now)
      const updated = store.readRoutines().find((x) => x.id === r.id)
      assert.equal(updated.lastRunAt, now.toISOString())
      assert.ok(Date.parse(updated.nextRunAt) > now.getTime())
      assert.deepEqual(store.readRunHistory(r.id), [expected('ran')])
      assert.equal(delivered.length, before + 2)
      assert.equal(errors.mock.callCount(), 4)

      fs.writeFileSync(file, contents)
      assert.equal(store.deleteRoutine(r.id).id, r.id)
      assert.equal(store.readRoutines().some((x) => x.id === r.id), false)
      assert.equal(errors.mock.callCount(), 5)
    })
  }

  await t.test('two due routines write history once, after saving routines and before delivery', async (t) => {
    const first = createDue()
    const second = createDue('builder')
    fs.writeFileSync(path.join(dataRoot, 'data/routine-runs.json'), '{}')
    const before = delivered.length
    const writes = []
    const rename = fs.renameSync
    t.mock.method(fs, 'renameSync', (from, to) => {
      writes.push(path.basename(to))
      assert.equal(delivered.length, before)
      return rename(from, to)
    })
    await scheduler.tick(now)
    assert.deepEqual(writes, ['routines.json', 'routine-runs.json'])
    assert.equal(delivered.length, before + 2)
    for (const delivery of delivered.slice(before)) {
      for (const r of [first, second]) {
        assert.deepEqual(delivery.history[r.id], [expected('ran')])
        const updated = delivery.routines.find((x) => x.id === r.id)
        assert.ok(Date.parse(updated.nextRunAt) > now.getTime())
      }
    }
    t.mock.restoreAll()
    store.deleteRoutine(first.id)
    store.deleteRoutine(second.id)
  })

  await t.test('deleting a routine without history does not write history', (t) => {
    const r = createDue()
    const writes = t.mock.method(fs, 'renameSync')
    store.deleteRoutine(r.id)
    assert.deepEqual(writes.mock.calls.map(({ arguments: [, to] }) => path.basename(to)), ['routines.json'])
  })

  await t.test('history write failures do not block scheduling, Run now, or deletion', async (t) => {
    const r = createDue()
    store.recordRuns([[r.id, expected('ran')]])
    const errors = t.mock.method(console, 'error', () => {})
    const rename = fs.renameSync
    t.mock.method(fs, 'renameSync', (from, to) => {
      if (path.basename(to) === 'routine-runs.json') throw new Error('History write failed')
      return rename(from, to)
    })
    const before = delivered.length
    await scheduler.tick(now)
    assert.ok(Date.parse(store.readRoutines().find((x) => x.id === r.id).nextRunAt) > now.getTime())
    const manualAt = new Date(now.getTime() + HOUR)
    const updated = await scheduler.runNow(r.id, manualAt)
    assert.equal(updated.lastRunAt, manualAt.toISOString())
    assert.equal(delivered.length, before + 2)
    assert.equal(store.deleteRoutine(r.id).id, r.id)
    assert.equal(store.readRoutines().some((x) => x.id === r.id), false)
    assert.equal(errors.mock.callCount(), 3)
  })

  await t.test('recordRuns caps persisted history and bot deletion removes only its routines and history', () => {
    const first = createDue('research')
    const second = createDue('research')
    const other = createDue('builder')
    const entries = Array.from({ length: 25 }, (_, i) => [
      first.id, expected('ran', false, new Date(now.getTime() + i * HOUR)),
    ])
    store.recordRuns([...entries, [second.id, expected('ran')], [other.id, expected('ran')]])
    assert.equal(store.readRunHistory(first.id).length, 20)
    assert.equal(store.readRunHistory(first.id)[0].at, new Date(now.getTime() + 24 * HOUR).toISOString())
    store.deleteBot('research')
    assert.deepEqual(store.readRunHistory(first.id), [])
    assert.deepEqual(store.readRunHistory(second.id), [])
    assert.deepEqual(store.readRunHistory(other.id), [expected('ran')])
    assert.deepEqual(store.readRoutines().map((r) => r.id), [other.id])
  })
})
