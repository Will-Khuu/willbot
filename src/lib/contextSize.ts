// Every message re-reads the whole conversation, so a long one makes each reply
// cost its full size. Past this many tokens the next message starts a new
// conversation; the old one stays searchable with search_history.
export const FRESH_START_TOKENS = 150_000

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

export function outgrown(tokens: number): boolean {
  return tokens > FRESH_START_TOKENS
}
