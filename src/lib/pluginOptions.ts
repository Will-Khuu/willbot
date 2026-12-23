import type { Options } from '@anthropic-ai/claude-agent-sdk'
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
// from will-bot's files for this session only; nothing is installed.
export function sessionPlugins(bot: Pick<Bot, 'template'>) {
  const entry = entryOf(bot)
  const dirs = [KIT_DIR, ...(entry ? [entry.dir] : [])]
  return {
    plugins: dirs.map((dir) => ({ type: 'local' as const, path: dir })),
    allowedTools: dirs.map((dir) => readRule(dir)),
  } satisfies Pick<Options, 'plugins' | 'allowedTools'>
}
