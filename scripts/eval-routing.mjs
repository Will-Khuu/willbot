// Gives will-bot the saved tasks with nobody named, and reports who gets each
// one. In tasks.json, expect lists who may get it, and ask says that asking the
// user is right too. Uses a little of your Claude plan and takes about a minute.
//   node scripts/eval-routing.mjs [model] [tries]
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { registerHooks } from 'node:module'

const model = process.argv[2] ?? 'sonnet'
const tries = Number(process.argv[3] ?? 2)
const AT_ONCE = 4
// Left in the temp folder afterwards.
process.env.WILLBOT_DATA = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wb-eval-routing-'))), 'data')
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith('package.json')) return { ...next(specifier, context), importAttributes: { type: 'json' } }
    const ours = context.parentURL?.includes('/src/lib/') && specifier.startsWith('./') && !path.extname(specifier)
    return next(ours ? `${specifier}.ts` : specifier, context)
  },
})
const { listBots } = await import('../src/lib/store.ts')
const { hireFromCatalog } = await import('../src/lib/hire.ts')
const { candidate, routeTask, takesTasks, worksInChat } = await import('../src/lib/routing.ts')

listBots()
for (const id of ['ams-marketing', 'ams-reporting', 'ams-work-requests', 'application-tracker', 'followup-drafter', 'interview-coach', 'job-scout', 'reviewer']) hireFromCatalog(id)
const bots = listBots()
const team = bots.filter((b) => takesTasks(b) || worksInChat(b)).map(candidate)
const kindOf = (id) => bots.find((b) => b.id === id).template ?? id

const cases = JSON.parse(fs.readFileSync('scripts/fixtures/routing/tasks.json', 'utf8'))
const queue = Array.from({ length: tries }, () => cases).flat()
const score = { right: 0, wrong: 0, asked: 0, broken: 0 }
let cost = 0
const started = Date.now()
await Promise.all(Array.from({ length: AT_ONCE }, async () => {
  for (let c = queue.shift(); c; c = queue.shift()) {
    const { route, costUsd } = await routeTask({ goal: c.goal, deliverable: c.file }, team, model)
    cost += costUsd
    // Wrong: someone got a task that isn't theirs. Asked: the user was asked needlessly.
    const result = !route ? 'broken' : route.to ? (c.expect.includes(kindOf(route.to.id)) ? 'right' : 'wrong') : c.ask ? 'right' : 'asked'
    score[result]++
    if (result !== 'right') console.log(`${result}: ${c.goal}\n  got ${route?.to?.name ?? (route?.fits.map((f) => f.name).join(' or ') || 'nobody')}: ${route?.reason ?? 'no answer'}`)
  }
}))
const all = cases.length * tries
console.log(`${model}: ${score.right}/${all} right, ${score.wrong} given to the wrong employee, ${score.asked} asked needlessly, ${score.broken} without an answer. $${(cost / all).toFixed(4)} each, ${Math.round((Date.now() - started) / 1000)}s.`)
process.exit(0)
