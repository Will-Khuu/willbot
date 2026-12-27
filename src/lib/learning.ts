import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { addTest, kindWords, resultWords, runCost, TEST_KIND_WORDS } from './evals'
import { reasonWords } from './improve'
import { getRun, suggestionsOf } from './runStore'
import { listPlaybooks } from './skill'
import { ensureFolder, getBot, readEvals, updateEvals } from './store'
import type { Bot, EvalRun } from './types'

// The learning loop: a correction is logged to corrections.md in the employee's
// folder and becomes a saved test; a weekly review runs those tests.

export type Correction = { request: string; did: string; wanted: string; playbook: string | null; fix: string | null; task?: string | null }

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
  if (c.task) lines.push(`- **Task:** ${c.task}`)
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
  const trend = previous ? ` (previous run: ${kindWords(previous)})` : ''
  const lines = [
    `Passed ${kindWords(run)}${trend} · playbooks ${run.playbooksVersion ?? 'not in git'} · $${runCost(run).toFixed(2)}`,
    ...run.results.map((r) => r.kind === 'task'
      ? `- ${r.pass ? 'PASS' : 'FAIL'} ${TEST_KIND_WORDS.task} ${JSON.stringify(r.input.slice(0, 120))}. ${resultWords(r)}`
      : `- ${r.pass ? 'PASS' : 'FAIL'} ${JSON.stringify(r.input.slice(0, 120))} → expected ${r.expectPlaybook ?? 'a direct answer'}, opened ${r.opened.join(', ') || 'nothing'}. ${resultWords(r)}`),
  ]
  return lines.join('\n')
}

// What keeps failing in tracked tasks, for the weekly review.
export function repeatsReport(bot: Pick<Bot, 'id'>): string {
  const open = suggestionsOf(bot.id).filter((s) => s.status !== 'dismissed')
  if (open.length === 0) return ''
  return ['', 'Repeated problems in tracked tasks. The user has fixes written and tested under Improvements; never edit a playbook yourself:',
    ...open.map((s) => `- ${s.playbook}: ${reasonWords(s)}. ${s.file ? `Suggested change: ${s.file}` : 'No fix written yet.'}`)].join('\n')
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
        task: z.string().nullable().default(null).describe('The id of the tracked task this is about, when another employee did the work. The correction then counts for them and their playbook.'),
        suggested_fix: z.string().trim().max(3000).nullable().default(null).describe('The playbook edit that would have prevented it, as before → after. Null if none.'),
      },
      async ({ request, did, wanted, playbook: given, task, suggested_fix }) => {
        const run = task ? getRun(task) : null
        const author = run && (run.requesterId === bot.id || run.employeeId === bot.id) ? getBot(run.employeeId) : null
        if (task && !author) return fail('You have no task with that id.')
        const who = author ?? bot
        const playbook = run?.brief.playbook?.file ?? given
        const known = playbook !== null && listPlaybooks(who).includes(playbook)
        if (known) {
          const test = { input: run?.brief.goal ?? request, expectPlaybook: playbook, lookFor: wanted, runId: run?.id ?? null }
          updateEvals(who.id, (file) => addTest(file, test, randomUUID(), new Date()))
        }
        const date = new Date().toISOString().slice(0, 10)
        ensureFolder(who)
        appendCorrection(who, correctionEntry({ request, did, wanted, playbook: known ? playbook : null, fix: suggested_fix, task: run?.id }, date, known))
        try {
          const { noticeRepeats } = await import('./improver')
          noticeRepeats(who.id)
        } catch (e) {
          // The correction itself is saved.
          console.error('will-bot: could not look for repeated corrections', e)
        }
        return text(known
          ? `Logged to corrections.md and saved as a test for ${playbook}.`
          : `Logged to corrections.md. Not saved as a test: ${playbook === null ? 'no playbook given' : `${playbook} is not one of your playbooks`}.`)
      },
    ),
    tool(
      'run_my_tests',
      'Run all your saved tests now and wait for the results (about 15 seconds for a routing test and a minute or two for a task test). Also lists what keeps failing in tracked tasks. Use it for your weekly review or after your playbooks change.',
      {},
      async () => {
        const { runEvals } = await import('./evalRunner')
        if (readEvals(bot.id).tests.length === 0) return repeatsReport(bot) ? text(`You have no saved tests yet.${repeatsReport(bot)}`) : fail('You have no saved tests yet.')
        try {
          await runEvals(bot.id)
        } catch (e) {
          return fail((e as Error).message)
        }
        const [run, previous] = readEvals(bot.id).runs
        return run ? text(runReport(run, previous ?? null) + repeatsReport(bot)) : fail('The run left no results.')
      },
    ),
  ]
}
