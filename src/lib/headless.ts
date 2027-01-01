import { query, type Options, type Query } from '@anthropic-ai/claude-agent-sdk'
import { detailInput, detailOutput } from './detail'
import { sdkEnv } from './env'
import type { ToolUse } from './evals'
import { sessionPlugins } from './pluginOptions'
import { employeeBlock } from './employeeBlock'
import { NO_TOKENS, type Tokens } from './runs'
import { noteLimitError, noteRateLimit } from './runtime'
import type { Bot } from './types'
import { parseLimitError } from './usage'

// One employee, one prompt, one answer: a Claude Code run nobody is chatting
// with. Tests and tracked tasks both use it.

export function employeeOptions(bot: Bot, cwd: string) {
  // These runs have none of the checks that keep it in its folder.
  if (bot.drive) throw new Error(`${bot.name} works only in its own chat.`)
  return {
    systemPrompt: { type: 'preset', preset: 'claude_code', append: employeeBlock(bot, { canRemember: false }), snapshot: false },
    settingSources: ['user', 'project', 'local'],
    cwd,
    model: bot.model ?? undefined,
    persistSession: false,
    mcpServers: {},
    strictMcpConfig: true,
    plugins: sessionPlugins(bot).plugins.map((p) => ({ ...p, skipMcpDiscovery: true })),
  } satisfies Options
}

// Ends a model's answer that must fit a schema; the only tool such a call needs.
export const ANSWER_TOOL = 'StructuredOutput'

export type ToolResult = ToolUse & { output: string; isError: boolean }
export type Outcome = {
  // Only the calls that worked. One that failed, was refused or never answered did nothing.
  toolUses: ToolUse[]
  reply: string
  answer: unknown
  costUsd: number
  tokens: Tokens
  model: string | null
  sessionId: string | null
  // Null when it finished. limited means the plan's limit stopped it.
  error: string | null
  limited: boolean
  overBudget: boolean
}

// What Claude Code put in the session by itself: instruction files, the skills
// on offer, how many it hid, and text that plugins add at the start.
export type Loaded = { files: string[]; skills: { name: string; path: string }[]; hidden: number; startup: string[] }

type Limits = { timeoutMs: number; signal?: AbortSignal; onTool?: (tool: ToolResult) => void; onLoaded?: (loaded: Loaded | null) => void }

const LOADED_WAIT_MS = 3000

async function askLoaded(q: Query): Promise<Omit<Loaded, 'startup'> | null> {
  try {
    const { memoryFiles, skills } = await q.getContextUsage()
    const listed = skills?.skillFrontmatter ?? []
    return {
      files: memoryFiles.map((f) => f.path),
      skills: listed.flatMap((s) => ('path' in s && typeof s.path === 'string' ? [{ name: s.name, path: s.path }] : [{ name: s.name, path: '' }])),
      hidden: (skills?.totalSkills ?? 0) - (skills?.includedSkills ?? 0),
    }
  } catch {
    return null
  }
}

export async function runHeadless(prompt: string, options: Options, { timeoutMs, signal, onTool, onLoaded }: Limits): Promise<Outcome> {
  const abortController = new AbortController()
  const timeout = AbortSignal.timeout(timeoutMs)
  const stop = signal ? AbortSignal.any([signal, timeout]) : timeout
  const onStop = () => abortController.abort()
  const out: Outcome = {
    toolUses: [], reply: '', answer: undefined, costUsd: 0, tokens: NO_TOKENS, model: null, sessionId: null,
    error: null, limited: false, overBudget: false,
  }
  const failed = (text: string) => {
    noteLimitError(text)
    out.limited ||= parseLimitError(text, new Date()) !== null
    out.error = text
  }
  const calls = new Map<string, ToolUse>()
  const startup: string[] = []
  let asking: ReturnType<typeof askLoaded> | null = null
  let finished = false
  let q: Query | null = null
  try {
    if (stop.aborted) onStop()
    else stop.addEventListener('abort', onStop, { once: true })
    q = query({ prompt, options: { ...options, abortController, env: sdkEnv() } })
    for await (const msg of q) {
      if (msg.type === 'rate_limit_event') noteRateLimit(msg.rate_limit_info)
      if (msg.type === 'system' && msg.subtype === 'hook_response' && msg.hook_event === 'SessionStart' && msg.output) startup.push(msg.output)
      if (msg.type === 'system' && msg.subtype === 'init' && onLoaded) asking = askLoaded(q)
      if (msg.type === 'assistant') {
        if (msg.error === 'rate_limit') out.limited = true
        if (msg.parent_tool_use_id === null && !msg.error) out.model = msg.message.model ?? out.model
        for (const block of msg.message.content) {
          if (block.type !== 'tool_use') continue
          calls.set(block.id, { name: block.name, input: block.input })
        }
      }
      if (msg.type === 'user' && Array.isArray(msg.message.content)) {
        for (const block of msg.message.content) {
          const use = block.type === 'tool_result' ? calls.get(block.tool_use_id) : undefined
          if (block.type !== 'tool_result' || !use || use.name === ANSWER_TOOL) continue
          if (block.is_error !== true) out.toolUses.push(use)
          onTool?.({ name: use.name, input: detailInput(use.name, (use.input ?? {}) as Record<string, unknown>), output: detailOutput(block.content), isError: block.is_error === true })
        }
      }
      if (msg.type === 'result') {
        finished = true
        out.sessionId = msg.session_id
        out.costUsd = msg.total_cost_usd
        out.tokens = Object.values(msg.modelUsage ?? {}).reduce<Tokens>((sum, u) => ({
          input: sum.input + u.inputTokens, cacheWrite: sum.cacheWrite + u.cacheCreationInputTokens,
          cacheRead: sum.cacheRead + u.cacheReadInputTokens, output: sum.output + u.outputTokens,
        }), NO_TOKENS)
        if (onLoaded) {
          const loaded = asking && (await Promise.race([asking, new Promise<null>((r) => setTimeout(r, LOADED_WAIT_MS, null))]))
          onLoaded(loaded && { ...loaded, startup })
        }
        out.overBudget = msg.subtype === 'error_max_budget_usd'
        if (msg.subtype !== 'success') failed(`It stopped early (${msg.subtype}).${msg.errors?.length ? ` ${msg.errors.join(' ')}` : ''}`)
        else if (msg.is_error) failed(msg.result || 'It ended with an error.')
        else {
          out.reply = msg.result
          out.answer = msg.structured_output
        }
      }
    }
    if (!finished) out.error = 'It ended without an answer.'
  } catch (e) {
    // A result that already came in stands, whatever closing the process did.
    if (!finished) failed(e instanceof Error ? e.message : String(e))
  } finally {
    stop.removeEventListener('abort', onStop)
    q?.close()
  }
  if (!finished && timeout.aborted && !signal?.aborted) out.error = `Timed out after ${Math.round(timeoutMs / 60_000)} minutes.`
  return out
}
