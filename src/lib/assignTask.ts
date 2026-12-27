import { tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { ANSWER_TASK, ASSIGN_TASK } from './guard'
import type { Bot } from './types'

// How an employee gives another one a tracked task, and passes on the user's
// answer when one is needed. The engine is loaded when used, because it sends
// results through agent.ts, which loads this file.

const name = (full: string) => full.replace(/^mcp__willbot__/, '')
const text = (t: string, isError = false) => ({ content: [{ type: 'text' as const, text: t }], isError })
const failure = (e: unknown) => text(e instanceof Error ? e.message : String(e), true)

export function taskTools(bot: Bot) {
  return [
    tool(
      name(ASSIGN_TASK),
      'Give another employee a tracked task that ends in one written file, such as a post, an email or a report. They work on it alone, will-bot checks the file, '
        + "the Reviewer checks it against its sources, and it goes back for fixes until it passes or stops. The outcome arrives later as a new message to you; don't wait for it. "
        + 'They see only what you pass here, and have only file tools: no web, no accounts, no commands.',
      {
        to: z.string().describe('The employee id, from list_teammates.'),
        goal: z.string().trim().min(1).max(500).describe('What to make, for whom, and what the reader should do next. One or two sentences.'),
        details: z.string().trim().max(20_000).default('').describe('Everything else the user said about it, in their words. Never add facts, limits or permissions of your own.'),
        deliverable: z.string().describe('The file to make: a plain name ending in .md, such as "partfinder-linkedin-post.md".'),
        sources: z.array(z.string()).max(20).default([]).describe('Full paths of the text files with the approved facts. A claim that is in none of them fails the review. If the user gave facts in chat, save them word for word to a file in your folder first.'),
        playbook: z.string().nullish().describe("The employee's playbook file to follow, such as linkedin-post.md, or null for none. Leave it out to let will-bot pick."),
      },
      async ({ to, goal, details, deliverable, sources, playbook }) => {
        try {
          const { startTask } = await import('./engine')
          const run = await startTask({ requesterId: bot.id, employeeId: to, goal, details, deliverable, sources, playbook })
          return text(`Task ${run.id} started${run.brief.playbook ? ` with the playbook ${run.brief.playbook.file}` : ' without a playbook'}. The outcome will arrive as a new message. Tell the user who has it, and don't wait.`)
        } catch (e) {
          return failure(e)
        }
      },
    ),
    tool(
      name(ANSWER_TASK),
      "Pass the user's answer on to a tracked task of yours that is waiting for them, or cancel the task when they ask. Use only what the user said. Accepting a draft that did not pass is theirs to do, in the Tasks list in the details panel.",
      {
        task: z.string().describe('The task id from the message about it.'),
        decision: z.enum(['revise', 'cancel']),
        answer: z.string().trim().max(10_000).default('').describe("The user's answer or what they want changed, in their words."),
      },
      async ({ task, decision, answer }) => {
        try {
          const { decideRun } = await import('./engine')
          const { getRun } = await import('./runStore')
          if (getRun(task)?.requesterId !== bot.id) return text('You have no task with that id.', true)
          decideRun(task, decision, answer, 'employee')
          return text(decision === 'cancel' ? 'Cancelled.' : 'Passed on. The outcome will arrive as a new message.')
        } catch (e) {
          return failure(e)
        }
      },
    ),
  ]
}
