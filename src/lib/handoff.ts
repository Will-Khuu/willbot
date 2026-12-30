import fs from 'node:fs'
import path from 'node:path'
import { query, type HookCallback, type Options } from '@anthropic-ai/claude-agent-sdk'
import { HANDOFFS_DIR } from './context'
import { ensureFolder } from './store'
import type { Bot } from './types'

// When a conversation grows too long, the employee writes a handoff and carries
// on from it in a new conversation.

const TIMEOUT_MS = 3 * 60 * 1000
const MAX_CHARS = 30_000

const REQUEST = `This conversation has grown long, so your next message from the user starts a new one, where you see none of this. Write the handoff you will continue from. Reply with the handoff only, in Markdown, and don't use any tools.

Include, leaving out what doesn't apply:
- What the user asked for, in their own words where the wording matters, and any limits or preferences they gave
- What is done, and the decisions made with their reasons
- What was tried and didn't work
- What is left, the very next step, and what finished looks like
- Anything you are waiting for, and any question the user hasn't answered
- Full paths and links for the files, pages and documents that matter. Don't copy what they already hold.

State only what this conversation shows, and say when you are unsure. Leave out passwords, keys and other secrets. Keep it under 1,000 words.`

const noTools: HookCallback = async () => ({
  hookSpecificOutput: {
    hookEventName: 'PreToolUse',
    permissionDecision: 'deny',
    permissionDecisionReason: 'Tools are off here. Reply with the handoff only.',
  },
})

// Asks a throwaway copy of the conversation, so the request and its answer
// never show in the chat. The options are the session's own, because a call
// that differs in its prompt or tools re-reads the whole conversation at full
// price. null when no handoff came back.
export async function requestHandoff(session: Options, conversation: string, signal: AbortSignal): Promise<string | null> {
  const abortController = new AbortController()
  const abort = () => abortController.abort()
  const timer = setTimeout(abort, TIMEOUT_MS)
  signal.addEventListener('abort', abort, { once: true })
  if (signal.aborted) abort()
  try {
    const q = query({
      prompt: REQUEST,
      options: {
        ...session,
        resume: conversation,
        forkSession: true,
        persistSession: false,
        maxTurns: 3,
        hooks: { PreToolUse: [{ hooks: [noTools] }] },
        abortController,
      },
    })
    for await (const msg of q) {
      if (msg.type === 'result') return msg.subtype === 'success' && !msg.is_error ? msg.result.trim().slice(0, MAX_CHARS) || null : null
    }
    return null
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
  }
}

export function saveHandoff(bot: Bot, text: string): string {
  const dir = path.join(ensureFolder(bot), HANDOFFS_DIR)
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `${new Date().toISOString().slice(0, 19).replace(/:/g, '')}.md`)
  fs.writeFileSync(file, `${text}\n`, { mode: 0o600 })
  return file
}

// Read when it is needed, so the user can correct the file first. null when it is gone.
export function handoffNote(file: string | undefined, searchTool: string): string | null {
  if (!file) return null
  let text: string
  try {
    text = fs.readFileSync(file, 'utf8').trim().slice(0, MAX_CHARS)
  } catch {
    return null
  }
  if (!text) return null
  return `(This is a new conversation: your earlier one grew long. You wrote the handoff below to carry on from it, and it is saved at ${file}. It was true when you wrote it, so check files and statuses before you rely on them. `
    + `For a detail it leaves out, use ${searchTool}. The user's message comes after it.)\n\n<handoff>\n${text}\n</handoff>`
}
