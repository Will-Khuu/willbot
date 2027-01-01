import fs from 'node:fs'
import path from 'node:path'
import { tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { BacklogRulesSchema, tryRules } from './backlog'
import { playbookFile } from './brief'
import { reportKind } from './checks'
import { workspaceProblem } from './clientWorkspace'
import { CARD_MAX } from './detail'
import { PROPOSE_BACKLOG_RULES } from './guard'
import { abortSignalOf, type CardConfirm } from './routineTools'
import { listPlaybooks, readOrEmpty } from './skill'
import { saveBacklogRules } from './store'
import type { Bot } from './types'

// How an employee gets the rules for a backlog report confirmed: what the
// columns and codes of a pull mean. It drafts them, code tries them on a real
// export, and only the user's yes on a card saves them.

const MAX_EXPORT_BYTES = 50 * 1024 * 1024
const text = (t: string, isError = false) => ({ content: [{ type: 'text' as const, text: t }], isError })

function readExportFile(file: string): { name: string; text: string } {
  if (!path.isAbsolute(file)) throw new Error(`Give the full path of ${file}.`)
  const stat = fs.statSync(file, { throwIfNoEntry: false })
  if (!stat?.isFile()) throw new Error(`There is no file ${file}.`)
  if (stat.size > MAX_EXPORT_BYTES) throw new Error(`${path.basename(file)} is larger than 50 MB.`)
  return { name: path.basename(file), text: fs.readFileSync(file, 'utf8') }
}

const bullets = (title: string, lines: readonly string[]) => (lines.length ? [title, ...lines.map((l) => `  - ${l}`), ''] : [])

export function backlogTools(bot: Bot, confirm: CardConfirm) {
  if (!listPlaybooks(bot).some((p) => reportKind(readOrEmpty(playbookFile(bot, p))) === 'work-order-backlog')) return []
  return [
    tool(
      'propose_backlog_rules',
      'Propose what the columns and codes of a pull mean, so will-bot can calculate the work order backlog from it. will-bot tries the rules on the export first and tells you what does not fit. '
        + 'Then the user sees them on a card, and only their yes saves them, for this pull, environment and site. Take every meaning from documentation or from the user. Never guess one: put what neither of them says in assumed.',
      {
        csv: z.string().describe('Full path of an export of this pull, as CSV.'),
        guide: z.string().describe('Full path of its _guide.md.'),
        rules: BacklogRulesSchema.describe([
          'pull, environment and site as the report will name them. columns: the exact heading in the export for each fact; blocker and hours may be null when it has none, and then the meaning of a blocked status is the hold reason.',
          'dates: how the export writes dates; CYYDDD is the JDE form, such as 126001. statuses: every code in the export, what it means in a few words, and its stage. Ready means it can be scheduled now. Blocked means it waits on something, such as parts or approval.',
          'priorities: every code; an empty code stands for no priority. only: what limits the report to the site and the order types, or an empty list when the whole export belongs in it. crewOptional: true when open orders may have no crew yet.',
        ].join(' ')),
        sources: z.array(z.string().trim().min(1).max(300)).min(1).max(20).describe('Where each part comes from: the document and its section, or "the user, in chat".'),
        assumed: z.array(z.string().trim().min(1).max(300)).max(20).describe('Each thing that neither the documentation nor the user says, in plain words. Empty when there is none.'),
      },
      async ({ csv, guide, rules, sources, assumed }, extra) => {
        try {
          const outside = workspaceProblem([], [], [csv, guide])
          if (outside) return text(outside, true)
          const trial = tryRules(rules, [csv, guide].map(readExportFile))
          if (!trial.ok) return text(`The user has not seen these rules, because they don't fit the export:\n${trial.reasons.map((r) => `- ${r}`).join('\n')}\nFix them from the documentation, or ask the user. Don't guess.`, true)
          const body = [...bullets('NOT IN THE DOCUMENTATION, SO CHECK THESE FIRST', assumed), trial.text, '', ...bullets('WHERE THE RULES COME FROM', sources)].join('\n').trimEnd()
          if (body.length > CARD_MAX) return text('The rules are too long to show the user in full. Shorten the meanings, sources and assumptions.', true)
          const decision = await confirm({
            action: `Use these rules for the work order backlog of ${rules.site}?`,
            detail: `They decide every number in reports from ${rules.pull} in ${rules.environment}. Approve them only if they match how AMS uses JD Edwards.`,
            body,
            review: true,
          }, abortSignalOf(extra) ?? new AbortController().signal)
          if (decision.behavior !== 'allow') return text(`Not saved. ${decision.message} Ask the user what is wrong, then propose the rules again.`, true)
          const { version } = saveBacklogRules(rules, sources, assumed)
          return text(`Saved as ${version}. Reports for ${rules.site} from ${rules.pull} in ${rules.environment} now use these rules. A task that was held can't be restarted, so start a new one.`)
        } catch (e) {
          return text(e instanceof Error ? e.message : String(e), true)
        }
      },
    ),
  ]
}

export const BACKLOG_ACTIVITY: Record<string, () => string> = { [PROPOSE_BACKLOG_RULES]: () => 'Proposed rules for the backlog report' }
