import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { z } from 'zod'
import { BotNameSchema } from './names.ts'
import { RoutineInputSchema } from './routines.ts'
import { pickNewest, READS_FOLDER_OF, TEMPLATE_IDS, TEMPLATES, templateById } from './templates.ts'

test('old stored bots default to no starter template', async () => {
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      const localTypeScript = specifier.startsWith('./') && !specifier.endsWith('.ts')
      return nextResolve(localTypeScript ? `${specifier}.ts` : specifier, context)
    },
  })
  try {
    const { StoredBotSchema } = await import('./types.ts')
    const oldBot = {
      id: 'tracker',
      name: 'Application Tracker',
      job: 'Tracks applications.',
      paused: false,
      builtin: null,
      createdAt: '2026-12-01T00:00:00.000Z',
    }
    assert.equal(StoredBotSchema.parse(oldBot).template, null)
    assert.equal(StoredBotSchema.parse({ ...oldBot, template: 'application-tracker' }).template, 'application-tracker')
  } finally {
    hooks.deregister()
  }
})

test('folder matching selects the newest template hire despite renames and ignores same-name custom bots', () => {
  const older = {
    id: 'older', name: 'Application Tracker', template: 'application-tracker', createdAt: '2026-12-01T00:00:00Z',
  }
  const newest = {
    id: 'newest', name: 'My applications', template: 'application-tracker', createdAt: '2026-12-03T00:00:00Z',
  }
  const custom = {
    id: 'custom', name: 'Application Tracker', template: null, createdAt: '2026-12-04T00:00:00Z',
  }
  const bots = [newest, custom, older]
  assert.equal(pickNewest(bots, 'application-tracker'), newest)
  assert.deepEqual(bots, [newest, custom, older])
  assert.equal(pickNewest([custom], 'application-tracker'), null)
  assert.equal(pickNewest(bots, 'followup-drafter'), null)
  assert.equal(pickNewest([], 'application-tracker'), null)
})

test('the job-search pack has four templates with unique ids supported by the hire enum', () => {
  assert.equal(TEMPLATES.length, 4)
  assert.equal(new Set(TEMPLATE_IDS).size, 4)
  assert.deepEqual(TEMPLATE_IDS, ['job-scout', 'application-tracker', 'interview-coach', 'followup-drafter'])
  const schema = z.enum(TEMPLATE_IDS)
  for (const template of TEMPLATES) assert.equal(schema.parse(template.id), template.id)
  assert.equal(schema.safeParse('unknown').success, false)
})

test('template names, jobs, and routines pass the existing input schemas', () => {
  const jobSchema = z.string().trim().min(1).max(500)
  for (const template of TEMPLATES) {
    assert.equal(BotNameSchema.parse(template.name), template.name)
    assert.equal(jobSchema.parse(template.job), template.job)
    for (const routine of template.routines) assert.deepEqual(RoutineInputSchema.parse(routine), routine)
  }
})

test('lookup returns the template or null for an unknown id', () => {
  for (const template of TEMPLATES) assert.equal(templateById(template.id), template)
  assert.equal(templateById('unknown'), null)
})

test('folder dependencies refer to real templates and let the drafter read the tracker', () => {
  assert.equal(READS_FOLDER_OF['followup-drafter'], 'application-tracker')
  for (const [reader, source] of Object.entries(READS_FOLDER_OF)) {
    assert.ok(templateById(reader), reader)
    assert.ok(templateById(source), source)
  }
})

test('starter routines have the promised schedules and the coach has none', () => {
  assert.deepEqual(templateById('job-scout').routines.map((routine) => routine.schedule), [{ kind: 'weekdays', time: '08:00' }])
  assert.deepEqual(templateById('application-tracker').routines.map((routine) => routine.schedule), [{ kind: 'weekly', day: 1, time: '09:00' }])
  assert.deepEqual(templateById('interview-coach').routines, [])
  assert.deepEqual(templateById('followup-drafter').routines.map((routine) => routine.schedule), [{ kind: 'weekdays', time: '17:00' }])
  assert.equal(templateById('job-scout').settings.browser, true)
})

test('follow-up drafts stay in files for the user to send', () => {
  const template = templateById('followup-drafter')
  assert.match(template.job, /never sends email or messages itself/i)
  assert.match(template.job, /files.*user to review and send/i)
  assert.match(template.routines[0].prompt, /Application Tracker/)
  assert.match(template.routines[0].prompt, /applications\.md/)
  assert.match(template.routines[0].prompt, /will-bot adds to your folders/i)
  assert.match(
    template.routines[0].prompt,
    /If you cannot read it, ask the user to add the Application Tracker's folder to your extra folders/i,
  )
  assert.match(template.routines[0].prompt, /Never send email or messages yourself/)
})
