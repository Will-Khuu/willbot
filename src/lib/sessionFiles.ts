import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { dataPath } from './dataDir'
import { sessionIdsInUse } from './store'
import type { BotId } from './types'

// Claude Code deletes a conversation it hasn't used for about 30 days. will-bot
// keeps a copy of each one a chat still uses, so an old chat can be continued.
// A copy has the layout of Claude Code's projects folder:
// data/sessions/<employee>/<session>/<project>/<session>.jsonl, with the
// session's own folder (its subagents) beside the file.
const SESSION_ID = /^[a-z0-9-]{1,64}$/i

function projectsDir(): string {
  return [process.env.CLAUDE_CONFIG_DIR || `${os.homedir()}${path.sep}.claude`, 'projects'].join(path.sep)
}

const copyDir = (botId: BotId, sessionId: string) => dataPath('sessions', botId, sessionId)

function projectOf(sessionId: string): string | null {
  const root = projectsDir()
  if (!fs.existsSync(root)) return null
  return fs.readdirSync(root).find((name) => fs.existsSync([root, name, `${sessionId}.jsonl`].join(path.sep))) ?? null
}

export function keepSession(botId: BotId, sessionId: string): void {
  if (!SESSION_ID.test(sessionId)) return
  const used = sessionIdsInUse(botId)
  if (used?.has(sessionId) === false) return
  const project = projectOf(sessionId)
  if (project === null) return
  const target = copyDir(botId, sessionId)
  const partial = `${target}.partial`
  fs.rmSync(partial, { recursive: true, force: true })
  fs.mkdirSync([partial, project].join(path.sep), { recursive: true, mode: 0o700 })
  for (const name of [`${sessionId}.jsonl`, sessionId]) {
    const from = [projectsDir(), project, name].join(path.sep)
    if (fs.existsSync(from)) fs.cpSync(from, [partial, project, name].join(path.sep), { recursive: true, mode: fs.constants.COPYFILE_FICLONE })
  }
  fs.rmSync(target, { recursive: true, force: true })
  fs.renameSync(partial, target)

  // An unreadable chat may use any copy.
  if (used === null) return
  const all = dataPath('sessions', botId)
  for (const name of fs.readdirSync(all)) {
    if (!used.has(name)) fs.rmSync([all, name].join(path.sep), { recursive: true, force: true })
  }
}

// Puts the copy back when Claude Code no longer has the conversation.
export function restoreSession(botId: BotId, sessionId: string): void {
  if (!SESSION_ID.test(sessionId) || projectOf(sessionId) !== null) return
  const copy = copyDir(botId, sessionId)
  if (fs.existsSync(copy)) fs.cpSync(copy, projectsDir(), { recursive: true, force: false })
}
