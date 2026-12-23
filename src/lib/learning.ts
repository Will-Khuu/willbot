import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { addTest, resultWords, runCost, summary } from './evals'
import { listPlaybooks } from './skill'
import { readEvals, updateEvals } from './store'
import type { Bot, EvalRun } from './types'

// The learning loop: a correction is logged to corrections.md in the employee's
// folder and becomes a saved test; a weekly review runs those tests.

export type Correction = { request: string; did: string; wanted: string; playbook: string | null; fix: string | null }

export function correctionEntry(c: Correction, date: string, savedAsTest: boolean): string {
  const lines = [
    `## ${date}: ${c.request.replace(/\s+/g, ' ').slice(0, 80)}`,
    '',
    `- **Request:** ${c.request}`,
    `- **What I did:** ${c.did}`,
    `- **What the user wanted:** ${c.wanted}`,
    `- **Playbook:** ${c.playbook ?? 'none fits (may need a new playbook)'}`,
    `- **Saved as a test:** ${savedAsTest ? 'yes' : 'no'}`,
  ]
  if (c.fix) lines.push('- **Suggested playbook fix:**', '', c.fix.split('\n').map((l) => `  ${l}`).join('\n'))
  return lines.join('\n') + '\n\n'
}

const HEADER = '# Corrections\n\nEvery time the user corrected me, newest last. Each one with a playbook is also a saved test.\n\n'

function appendCorrection(bot: Bot, entry: string): void {
  const file = `${bot.folder}/corrections.md`
  if (!fs.existsSync(file)) fs.writeFileSync(file, HEADER)
  fs.appendFileSync(file, entry)
}

export function runReport(run: EvalRun, previous: EvalRun | null): string {
  const { passed, total } = summary(run)
  const trend = previous ? ` (previous run: ${summary(previous).passed}/${previous.total})` : ''
  const lines = [
    `${passed}/${total} passed${trend} · playbooks ${run.playbooksVersion ?? 'not in git'} · $${runCost(run).toFixed(2)}`,
    ...run.results.map((r) => `- ${r.pass ? 'PASS' : 'FAIL'} ${JSON.stringify(r.input.slice(0, 120))} → expected ${r.expectPlaybook ?? 'a direct answer'}, opened ${r.opened.join(', ') || 'nothing'}. ${resultWords(r)}`),
  ]
  return lines.join('\n')
}

const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] })
const fail = (t: string) => ({ ...text(t), isError: true })

export function learningTools(bot: Bot) {
  return [
    tool(
      'log_correction',
      'Log a correction from the user: they said you did something wrong or wanted it done differently. '
        + 'It is appended to corrections.md in your folder and, when a playbook fits, saved as a test so the mistake is checked from now on. '
        + 'Call it once per correction, then fix the work.',
      {
        request: z.string().trim().min(1).max(2000).describe("The user's original request, in their words."),
        did: z.string().trim().min(1).max(1000).describe('What you did that was wrong.'),
        wanted: z.string().trim().min(1).max(1000).describe('What a good answer does instead, as the user described it. This becomes the test\'s pass criteria.'),
        playbook: z.string().trim().max(100).nullable().default(null).describe('The playbook file that should have handled it, e.g. "recruiter-message.md". Null if none fits.'),
        suggested_fix: z.string().trim().max(3000).nullable().default(null).describe('The playbook edit that would have prevented it, as before → after. Null if none.'),
      },
      async ({ request, did, wanted, playbook, suggested_fix }) => {
        const known = playbook !== null && listPlaybooks(bot).includes(playbook)
        if (known) {
          updateEvals(bot.id, (file) => addTest(file, { input: request, expectPlaybook: playbook, lookFor: wanted }, randomUUID(), new Date()))
        }
        const date = new Date().toISOString().slice(0, 10)
        appendCorrection(bot, correctionEntry({ request, did, wanted, playbook: known ? playbook : null, fix: suggested_fix }, date, known))
        return text(known
          ? `Logged to corrections.md and saved as a test for ${playbook}.`
          : `Logged to corrections.md. Not saved as a test: ${playbook === null ? 'no playbook given' : `${playbook} is not one of your playbooks`}.`)
      },
    ),
    tool(
      'run_my_tests',
      'Run all your saved tests now and wait for the results (about 15 seconds per test). Use it for your weekly review or after your playbooks change.',
      {},
      async () => {
        const { runEvals } = await import('./evalRunner')
        if (readEvals(bot.id).tests.length === 0) return fail('You have no saved tests yet.')
        try {
          await runEvals(bot.id)
        } catch (e) {
          return fail((e as Error).message)
        }
        const [run, previous] = readEvals(bot.id).runs
        return run ? text(runReport(run, previous ?? null)) : fail('The run left no results.')
      },
    ),
  ]
}
