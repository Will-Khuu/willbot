import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, beforeEach, test } from 'node:test'
import { loadLib } from './testing.mjs'

const { EGG_JOB, SHIPPED_EGG_JOBS } = await loadLib('hr.ts')
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wb-hr-')))
const data = (...parts) => path.join(tmp, 'data', ...parts)
after(() => fs.rmSync(tmp, { recursive: true, force: true }))
beforeEach(() => fs.rmSync(data(), { recursive: true, force: true }))

const testing = new URL('./testing.mjs', import.meta.url).href
// Each call is a server start: a new process, so nothing is remembered.
const start = (before = '') => execFileSync(process.execPath, ['--input-type=module', '-e', `
  const { loadLib } = await import(${JSON.stringify(testing)})
  const store = await loadLib('store.ts')
  ${before}
  const { startHr } = await loadLib('hrMigration.ts')
  startHr()
`], { cwd: tmp, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

const read = (file) => JSON.parse(fs.readFileSync(data(file), 'utf8'))
const egg = () => read('bots.json').find((b) => b.id === 'egg')
const chat = () => (fs.existsSync(data('chats/egg.json')) ? read('chats/egg.json').items : [])
const routines = () => (fs.existsSync(data('routines.json')) ? read('routines.json') : [])

// An install from before HR, with this job and the old Can hire setting.
function oldInstall(job, { without = false } = {}) {
  const bot = (id, over) => ({ id, name: id, job: 'Helps.', paused: false, builtin: null, createdAt: '2026-12-01T00:00:00.000Z', ...over })
  const bots = [bot('research', {}), ...(without ? [] : [bot('egg', { name: 'Dr Egg', job, hire: true })])]
  fs.mkdirSync(data(), { recursive: true })
  fs.writeFileSync(data('bots.json'), JSON.stringify(bots))
}

test('a new install starts with the new job and the checkup, and no message', () => {
  start()
  assert.equal(egg().job, EGG_JOB)
  assert.equal('hire' in egg(), false)
  const [routine, ...rest] = routines()
  assert.deepEqual(rest, [])
  assert.deepEqual([routine.botId, routine.name, routine.enabled, routine.check], ['egg', 'Weekly checkup', true, 'team-health'])
  assert.deepEqual(routine.schedule, { kind: 'weekly', day: 1, time: '09:00' })
  assert.deepEqual(chat(), [])
})

test('every shipped job is replaced, and one message explains it', () => {
  assert.equal(SHIPPED_EGG_JOBS.length, 3)
  for (const job of SHIPPED_EGG_JOBS) {
    fs.rmSync(data(), { recursive: true, force: true })
    oldInstall(job)
    start()
    assert.equal(egg().job, EGG_JOB)
    assert.equal(chat().length, 1)
    assert.doesNotMatch(chat()[0].text, /left it alone/)
  }
})

test('an edited job is kept word for word, and the new one is offered', () => {
  const mine = `${SHIPPED_EGG_JOBS[2]} And tells jokes.`
  oldInstall(mine)
  start()
  assert.equal(egg().job, mine)
  assert.ok(chat()[0].text.includes(EGG_JOB))
  assert.equal(routines().length, 1)
})

test('a removed Dr Egg stays removed', () => {
  oldInstall('', { without: true })
  start()
  assert.equal(egg(), undefined)
  assert.deepEqual(routines(), [])
  assert.deepEqual(chat(), [])
})

test('a second start changes nothing, and a deleted checkup stays deleted', () => {
  oldInstall(SHIPPED_EGG_JOBS[0])
  start()
  fs.writeFileSync(data('routines.json'), '[]')
  start()
  assert.deepEqual(routines(), [])
  assert.equal(chat().length, 1)
})

test('a start cut off before the end is finished by the next one, without repeats', () => {
  oldInstall(SHIPPED_EGG_JOBS[1])
  start()
  fs.rmSync(data('migrations.json'))
  start()
  assert.equal(routines().length, 1)
  assert.equal(chat().length, 1)
  assert.equal(egg().job, EGG_JOB)
})

test('a server that does not run the routines leaves everything alone', () => {
  oldInstall(SHIPPED_EGG_JOBS[0])
  fs.writeFileSync(data('scheduler.lock'), String(process.pid))
  start()
  assert.equal(egg().job, SHIPPED_EGG_JOBS[0])
  assert.equal(fs.existsSync(data('migrations.json')), false)
})

test('the shipped jobs match what will-bot really released', () => {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' })
  let commits
  try {
    commits = git('log', '--format=%h', '-GEGG_JOB', '--', 'src/lib/store.ts').split('\n').filter(Boolean)
  } catch {
    return
  }
  const released = commits.flatMap((c) => {
    const source = git('show', `${c}:src/lib/store.ts`)
    const lines = /const EGG_JOB = \[([\s\S]*?)\]\.join/.exec(source)?.[1]
    return lines ? [[...lines.matchAll(/^ {2}'(.*)',$/gm)].map((m) => m[1]).join(' ')] : []
  })
  for (const job of released) assert.ok(SHIPPED_EGG_JOBS.includes(job), job)
})
