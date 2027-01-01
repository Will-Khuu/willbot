import type { HookCallback, Options } from '@anthropic-ai/claude-agent-sdk'
import { entryOf, KIT_DIR } from './marketplace'
import type { Bot } from './types'

// Plugin folders are outside every employee's folder, so without this rule
// opening a playbook asks the user. Claude Code writes an absolute path in a
// rule with two slashes, and C:\ as /c/.
export function readRule(dir: string, platform: NodeJS.Platform = process.platform): string {
  const posix = platform === 'win32' ? `/${dir[0]!.toLowerCase()}${dir.slice(2).replaceAll('\\', '/')}` : dir
  return `Read(/${posix}/**)`
}

// The kit for everyone, plus a marketplace employee's own plugin. They load
// from will-bot's files for this session only; nothing is installed. The kit is
// about working with others and files, so a locked employee goes without it.
export function sessionPlugins(bot: Pick<Bot, 'template'> & Partial<Pick<Bot, 'drive'>>) {
  const entry = entryOf(bot)
  const dirs = [...(bot.drive ? [] : [KIT_DIR]), ...(entry ? [entry.dir] : [])]
  return {
    plugins: dirs.map((dir) => ({ type: 'local' as const, path: dir })),
    allowedTools: dirs.map((dir) => readRule(dir)),
  } satisfies Pick<Options, 'plugins' | 'allowedTools'>
}

// Added to every message a marketplace employee gets. Left to the skill's
// description alone, an employee that had read one playbook seldom opened the
// next one it needed later in the same chat.
export function playbookReminder(bot: Pick<Bot, 'template'>): Pick<NonNullable<Options['hooks']>, 'UserPromptSubmit'> {
  const entry = entryOf(bot)
  if (!entry) return {}
  const remind: HookCallback = async () => ({
    hookSpecificOutput: {
      hookEventName: 'UserPromptSubmit',
      additionalContext: `Reminder from will-bot: if this message gives you a task, work from the playbook that fits it. Use the ${entry.id}:playbooks skill and read that playbook before you start, unless its text is already in this chat. A different playbook doesn't count. Small talk needs none.`,
    },
  })
  return { UserPromptSubmit: [{ hooks: [remind] }] }
}
