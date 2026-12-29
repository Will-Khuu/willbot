// Fills a new data folder with one made-up scene, through will-bot's own code:
//   node scripts/fixtures/dashboard/seed.mjs --scene busy|cleared|empty --data <new folder> [--extra]
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { registerHooks } from 'node:module'
import { setTimeout as pause } from 'node:timers/promises'
import { parseArgs } from 'node:util'

const { values: args } = parseArgs({ options: { scene: { type: 'string' }, data: { type: 'string' }, extra: { type: 'boolean', default: false } } })
if (!['busy', 'cleared', 'empty'].includes(args.scene) || !args.data) throw new Error('Usage: seed.mjs --scene busy|cleared|empty --data <new folder> [--extra]')
if (args.extra && args.scene !== 'busy') throw new Error('--extra goes with --scene busy.')

// Read before the scene's clock moves.
const TODAY = Date.now()
const repo = path.resolve(import.meta.dirname, '../../..')
if (fs.existsSync(args.data) && fs.readdirSync(args.data).length) throw new Error(`${args.data} is not empty. A scene needs a new folder.`)
fs.mkdirSync(args.data, { recursive: true, mode: 0o700 })
const data = fs.realpathSync(args.data)

// Nothing from this computer's own Claude Code or will-bot can reach the scene.
for (const name of Object.keys(process.env)) if (/^(ANTHROPIC|CLAUDE|WILLBOT)/.test(name)) delete process.env[name]
process.env.HOME = path.join(data, 'home')
process.env.WILLBOT_DATA = data
fs.mkdirSync(process.env.HOME)
// The stand-in for Claude starts only on a folder with this file. runs is filled in at the end.
const saveScene = (runs) => fs.writeFileSync(path.join(data, 'scene.json'), `${JSON.stringify({ scene: args.scene, extra: args.extra, runs }, null, 2)}\n`)
saveScene({})
process.chdir(repo)
await import('./scripted-claude.mjs')

if (args.scene !== 'empty') saveScene(await seed())
console.log(data)
process.exit(0)

async function seed() {
  // will-bot stamps everything with the current time, so the clock is moved instead of the records.
  const RealDate = Date
  let offset = 0
  globalThis.Date = class extends RealDate {
    constructor(...given) {
      if (given.length) super(...given)
      else super(RealDate.now() + offset)
    }
    static now() {
      return RealDate.now() + offset
    }
  }
  const hoursAgo = (hours) => (offset = -hours * 3_600_000)
  const daysAgo = (days) => hoursAgo(days * 24)

  // The invitation follows a playbook with an approval step, which the marketplace has none of.
  // Tasks keep a copy of their playbook and workflow, so only this script needs the folder.
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'willbot-seed-'))
  process.on('exit', () => fs.rmSync(app, { recursive: true, force: true }))
  for (const name of ['employee-kit', 'report-pages']) fs.symlinkSync(path.join(repo, name), path.join(app, name))
  fs.cpSync(path.join(repo, 'marketplace'), path.join(app, 'marketplace'), { recursive: true })
  const playbooks = path.join(app, 'marketplace/ams-marketing/skills/playbooks')
  fs.mkdirSync(path.join(playbooks, 'workflows'), { recursive: true })
  fs.writeFileSync(path.join(playbooks, 'playbooks/event-invitation.md'), [
    '---', 'sections: Subject, Email', 'words: Email 1-120', 'workflow: draft-approval.json', '---', '',
    '# Event invitation', '', '1. Open with the reader\'s own problem.', '2. Give the place, the time and how many can come.', '3. Ask for one thing.', '',
  ].join('\n'))
  fs.writeFileSync(path.join(playbooks, 'workflows/draft-approval.json'), JSON.stringify({
    start: 'draft',
    nodes: {
      draft: { type: 'draft', next: [{ when: 'missing', to: 'fix' }, { to: 'check' }] },
      check: { type: 'check', next: [{ when: 'passed', to: 'review' }, { when: 'failed', to: 'draft', atMost: 'drafts' }, { to: 'fix' }] },
      review: { type: 'review', next: [{ when: 'passed', to: 'approve' }, { when: 'failed', to: 'draft', atMost: 'drafts' }, { to: 'fix' }] },
      fix: { type: 'human', next: [{ when: 'accept', to: 'done' }, { to: 'draft' }] },
      approve: { type: 'human', ask: 'Is this invitation ready to use? Approving it saves the file. Nothing is sent.', next: [{ when: 'accept', to: 'done' }, { to: 'draft' }] },
      done: { type: 'end', status: 'succeeded' },
    },
  }))

  registerHooks({
    resolve(specifier, context, next) {
      if (specifier.endsWith('.json')) return { ...next(specifier, context), importAttributes: { type: 'json' } }
      const isLib = context.parentURL?.includes('/src/lib/') && specifier.startsWith('./') && !path.extname(specifier)
      return next(isLib ? `${specifier}.ts` : specifier, context)
    },
  })
  process.chdir(app)
  const lib = (name) => import(new URL(`../../../src/lib/${name}`, import.meta.url).href)
  const store = await lib('store.ts')
  const { hireFromCatalog } = await lib('hire.ts')
  const { decideRun, startTask } = await lib('engine.ts')
  const { closeRunStore, getRun } = await lib('runStore.ts')
  const { rt } = await lib('runtime.ts')
  const { isQuiet } = await lib('session.ts')
  const { exportPair, REQUEST, STATUS, writePair } = await lib('backlogFixture.mjs')

  async function until(what, ready) {
    for (let i = 0; i < 1500; i++) {
      if (ready()) return
      await pause(20)
    }
    throw new Error(`The scene got stuck: ${what}.`)
  }
  const chatsAreDone = () => rt.sending.size === 0 && [...rt.sessions.values()].every((s) => isQuiet(s.state))
  // Also waits until whoever asked was told, so nothing is left to do when the server starts.
  async function reaches(id, status) {
    await until(`${getRun(id).brief.goal} is ${getRun(id).status}, not ${status}`, () => getRun(id).status === status && getRun(id).reported === status && chatsAreDone())
    return id
  }
  const task = async (input) => (await startTask({ requesterId: 'chief', playbook: null, ...input })).id
  const doTask = async (status, input) => reaches(await task(input), status)

  daysAgo(45)
  for (const bot of store.listBots()) if (bot.id !== 'chief' && !(args.extra && bot.id === 'builder')) store.deleteBot(bot.id)
  const reporting = hireFromCatalog('ams-reporting').bot.id
  const marketing = hireFromCatalog('ams-marketing').bot.id
  hireFromCatalog('reviewer')

  const files = path.join(data, 'scene-files')
  fs.mkdirSync(files)
  const notes = path.join(files, 'customer-day-notes.md')
  fs.writeFileSync(notes, [
    '# Customer day', '', 'It is at the North Mill training room. Doors open at 9 in the morning.',
    'Larkspur Paper can bring up to six people. Dana Whitfield is their contact.', 'Two planners show how they plan a week around late parts.', '',
  ].join('\n'))
  const runs = {}

  if (args.extra) {
    daysAgo(40)
    runs.oldWaiting = await doTask('waiting_human', { employeeId: marketing, goal: 'Write to a supplier about late parts', deliverable: 'supplier-letter.md', sources: [notes] })
    // Nobody asked for it, so will-bot has no chat to track it in.
    runs.withoutItem = await doTask('waiting_human', { requesterId: null, employeeId: marketing, goal: 'Write the note for the room booking', deliverable: 'room-booking-note.md', sources: [notes] })
    for (let n = 1; n <= 35; n++) {
      daysAgo(39 - n)
      await doTask('succeeded', { requesterId: null, employeeId: marketing, goal: `Write planning tip ${n}`, deliverable: `planning-tip-${n}.md`, sources: [notes], review: false })
    }
  }

  hoursAgo(70)
  runs.post = await doTask('succeeded', { employeeId: marketing, goal: 'Write a short post about the customer day', deliverable: 'customer-day-post.md', sources: [notes] })

  // will-bot checks on a waiting item after 3 days by itself, which must not happen during a test.
  hoursAgo(48)
  store.createItem(marketing, {
    title: 'Larkspur Paper to send the names for the customer day', status: 'waiting', due: day(0),
    detail: 'Waiting for Dana Whitfield, who said she would send up to six names.',
  })

  hoursAgo(28)
  runs.invitation = await doTask('waiting_human', {
    employeeId: marketing, goal: 'Draft an invitation to the customer day for Larkspur Paper', deliverable: 'larkspur-invitation.md', sources: [notes], playbook: 'event-invitation.md',
    details: 'It goes to Dana Whitfield. Ask her for the names of the people who are coming.',
  })
  hoursAgo(26)
  decideRun(runs.invitation, 'revise', 'Too much marketing talk. Open with the late parts question she asked us.', 'user')
  await reaches(runs.invitation, 'waiting_human')
  const { itemId } = getRun(runs.invitation)
  store.saveItems(store.listItems().map((i) => (i.id === itemId ? { ...i, due: day(1) } : i)))

  hoursAgo(24)
  store.createItem('chief', {
    title: 'Bramble Hill Foods to return the site access form', status: 'waiting',
    detail: 'Their site office has the form. It is needed before the next visit.',
  })

  hoursAgo(20)
  runs.handout = await doTask('succeeded', { employeeId: marketing, goal: 'Write a handout for the training room', deliverable: 'training-room-handout.md', sources: [notes] })

  hoursAgo(6)
  const report = { employeeId: reporting, report: REQUEST, playbook: undefined }
  runs.backlog = await doTask('succeeded', {
    ...report, goal: 'Build the work order backlog report for North Mill', deliverable: 'north-mill-backlog.md', sources: writePair(path.join(files, 'complete-export'), exportPair()),
  })

  hoursAgo(3)
  runs.blocked = await doTask('waiting_human', {
    ...report, goal: 'Refresh the North Mill backlog report with the new export', deliverable: 'north-mill-backlog-refresh.md',
    sources: writePair(path.join(files, 'incomplete-export'), exportPair({ status: STATUS.partial })),
  })

  if (args.scene === 'cleared') {
    hoursAgo(2)
    decideRun(runs.invitation, 'accept', '', 'user')
    await reaches(runs.invitation, 'succeeded')
    decideRun(runs.blocked, 'cancel', '', 'user')
  }

  if (args.extra) {
    hoursAgo(1)
    store.createItem('chief', { title: 'Choose the lunch for the customer day', status: 'needs_you', detail: 'The kitchen needs to know a week ahead: soup or sandwiches.' })
    const twin = { employeeId: marketing, goal: 'Write the holiday cover note', deliverable: 'holiday-cover-note.md', sources: [notes] }
    runs.twinA = await doTask('waiting_human', twin)
    runs.twinB = await doTask('waiting_human', twin)
  }

  hoursAgo(0.3)
  runs.running = await task({ employeeId: marketing, goal: 'Put together the customer day pack', deliverable: 'customer-day-pack.md', sources: [notes] })
  await until('the pack waits for its first part', () => getRun(runs.running).status === 'waiting_child' && chatsAreDone())

  offset = 0
  // Tomorrow at the earliest, so neither can start while the scene is in use today.
  store.createRoutine(reporting, { name: 'Check for a new export', prompt: 'Say whether a new export has arrived.', schedule: weekly(1, '09:00'), precheck: null })
  store.createRoutine(marketing, { name: 'Customer day sign-ups', prompt: 'List who has not answered yet.', schedule: weekly(2, '08:30'), precheck: null })

  closeRunStore()
  process.chdir(repo)
  return runs
}

function local(days) {
  const at = new Date(TODAY)
  at.setHours(12, 0, 0, 0)
  at.setDate(at.getDate() + days)
  return at
}

function day(days) {
  const at = local(days)
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`
}

function weekly(days, time) {
  return { kind: 'weekly', day: local(days).getDay(), time }
}
