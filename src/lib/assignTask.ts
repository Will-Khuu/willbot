import { tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { workspaceProblem } from './clientWorkspace'
import { ANSWER_TASK, ASSIGN_TASK } from './guard'
import { hopsOf } from './runtime'
import { candidate, routeTask, savesToAccount, takesTasks, worksInChat } from './routing'
import { listBots } from './store'
import { HOP_LIMIT_REASON, nextHops } from './teammates'
import type { Bot } from './types'

// How an employee gives another one a tracked task, and passes on the user's
// answer when one is needed. The engine is loaded when used, because it sends
// results through agent.ts, which loads this file.

const name = (full: string) => full.replace(/^mcp__willbot__/, '')
const text = (t: string, isError = false) => ({ content: [{ type: 'text' as const, text: t }], isError })
const failure = (e: unknown) => text(e instanceof Error ? e.message : String(e), true)

function unsure(fits: readonly { id: string; name: string }[], reason: string): string {
  if (fits.length === 0) return `Not started: this is nobody's job. ${reason} Tell the user. They can hire someone from the marketplace, or name who should do it anyway.`
  return `Not started: more than one employee could do this. ${reason} Ask the user to pick, then call this again with that id in to: ${fits.map((c) => `${c.name} (${c.id})`).join(', ')}.`
}

type Method = { playbook?: string | null; report?: { pull: string; environment: string; site: string; cutoff: string } }

export function taskTools(bot: Bot) {
  const isChief = bot.builtin === 'chief'
  return [
    tool(
      name(ASSIGN_TASK),
      'Give another employee a tracked task that ends in one written file, such as a post, an email or a report. They work on it alone, will-bot checks the file, '
        + "the Reviewer checks it against its sources, and it goes back for fixes until it passes or stops. The outcome arrives later as a new message to you; don't wait for it. "
        + 'They see only what you pass here, and have only file tools: no web, no accounts, no commands.',
      {
        to: z.string().optional().describe('The employee id, from list_teammates. Leave it out when the user named nobody and it is not plain whose job it is: will-bot then picks, or tells you to ask.'),
        goal: z.string().trim().min(1).max(500).describe('What to make, for whom, and what the reader should do next. One or two sentences.'),
        details: z.string().trim().max(20_000).default('').describe('Everything else the user said about it, in their words. Never add facts, limits or permissions of your own.'),
        deliverable: z.string().describe('The file to make: a plain name ending in .md, such as "partfinder-linkedin-post.md".'),
        sources: z.array(z.string()).max(20).default([]).describe('Full paths of the text files with the approved facts. A claim that is in none of them fails the review. If the user gave facts in chat, save them word for word to a file in your folder first.'),
        // How the work is done, and what it needs to know, is not the Chief's to settle.
        ...(isChief ? {} : {
          playbook: z.string().nullish().describe("The employee's playbook file to follow, such as linkedin-post.md, or null for none. Leave it out to let will-bot pick."),
          report: z.object({
            pull: z.string().describe('The name of the pull, as in the file names.'),
            environment: z.string().describe('The environment the user expects the export to come from.'),
            site: z.string().describe('The one site it is about.'),
            cutoff: z.string().describe('The date the report is for, as YYYY-MM-DD.'),
          }).optional().describe("Only for a work order backlog. will-bot then calculates it from the export, given in sources as its CSV and its _guide.md. Use what the user said, and ask for what they didn't. You may give this one to yourself: leave out to."),
        }),
      },
      async ({ to, goal, details, deliverable, sources, ...rest }) => {
        const { playbook, report }: Method = isChief ? {} : rest
        try {
          // Results come back as turns of their own, so assigning again and again must end like messages do.
          if (nextHops(hopsOf(bot.id)) === null) return text(HOP_LIMIT_REASON, true)
          // Before a model picks who does it.
          const outside = workspaceProblem([], [], sources)
          if (outside) return text(`Not started: ${outside}`, true)
          const { reportPlaybook, startTask } = await import('./engine')
          let employeeId = to ?? (report && reportPlaybook(bot) ? bot.id : undefined)
          let routed: string | undefined
          if (employeeId === undefined) {
            const { route } = await routeTask({ goal, details, deliverable }, listBots().filter((b) => b.id !== bot.id && (takesTasks(b) || worksInChat(b))).map(candidate))
            if (!route) return text("Not started: will-bot couldn't work out who should do this. Ask the user who, then call this again with their id in to.", true)
            if (!route.to) return text(unsure(route.fits, route.reason))
            employeeId = route.to.id
            routed = route.reason
          }
          const employee = listBots().find((b) => b.id === employeeId)
          if (employee && employee.id !== bot.id && savesToAccount(employee)) return text(`Not started: ${employee.name} saves its work to a connected account, which a task can't reach. Send it the user's request with message_teammate, in their words. It asks for whatever it needs.`, true)
          const run = await startTask({ requesterId: bot.id, employeeId, routed, goal, details, deliverable, sources, playbook, report })
          return text(`Task ${run.id} started by ${listBots().find((b) => b.id === employeeId)?.name}${run.brief.playbook ? ` with the playbook ${run.brief.playbook.file}` : ' without a playbook'}. The outcome will arrive as a new message. Tell the user who has it, and don't wait.`)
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
        request: z.string().default('').describe('The request id from the newest message about it. Leave it out only to cancel a task that is still working.'),
        decision: z.enum(['revise', 'cancel']),
        answer: z.string().trim().max(10_000).default('').describe("The user's answer or what they want changed, in their words."),
      },
      async ({ task, request, decision, answer }) => {
        try {
          const { decideRun, stopRun } = await import('./engine')
          const { contactFor } = await import('./asks')
          const { getRun } = await import('./runStore')
          const run = getRun(task)
          if (!run || contactFor(run) !== bot.id) return text('You have no task with that id.', true)
          if (decision === 'cancel' && !request) stopRun(task)
          else decideRun(task, request, decision, answer, 'employee')
          return text(decision === 'cancel' ? 'Cancelled.' : 'Passed on. The outcome will arrive as a new message.')
        } catch (e) {
          return failure(e)
        }
      },
    ),
  ]
}
