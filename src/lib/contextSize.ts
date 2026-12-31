// Employees think less clearly the longer their conversation gets, and every
// message re-reads all of it. Past this many tokens the next message starts a
// new conversation with a handoff; the old one stays searchable with search_history.
export const FRESH_START_TOKENS = 250_000
// Claude Code compacts a conversation when it nearly fills the model's window,
// so a model with a small window has to hand off before that.
const WINDOW_SHARE = 0.75

type Usage = {
  input_tokens: number
  cache_creation_input_tokens?: number | null
  cache_read_input_tokens?: number | null
}

// The tokens a model call read: the conversation's size at that point, or 0 when unreported.
export function contextTokens(u: Usage | undefined): number {
  if (!u) return 0
  return u.input_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0)
}

// How much the model can hold, from a turn's usage by model. Claude Code may
// name the model with a suffix, as in "claude-opus-5-6[1m]". null when unreported.
export function windowOf(usage: Record<string, { contextWindow: number }> | undefined, model: string): number | null {
  const entry = Object.entries(usage ?? {}).find(([name]) => name === model || name.startsWith(`${model}[`))
  return entry?.[1].contextWindow || null
}

export function outgrown(tokens: number, window: number | null): boolean {
  return tokens > Math.min(FRESH_START_TOKENS, (window ?? Infinity) * WINDOW_SHARE)
}
