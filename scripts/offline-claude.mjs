// A stand-in for Claude, so a live test script can run without a paid session:
//   OFFLINE='{"draft":"…"}' node --import ./scripts/offline-claude.mjs scripts/eval-context.mjs 1 0
// OFFLINE holds draft, the text of every draft, and claims, what every review
// lists. Reviews give full marks. It never calls Claude.
import fs from 'node:fs'
import path from 'node:path'
import { registerHooks } from 'node:module'

registerHooks({
  resolve: (specifier, context, next) =>
    (specifier === '@anthropic-ai/claude-agent-sdk' ? { url: import.meta.url, shortCircuit: true } : next(specifier, context)),
})

const { draft = '', claims = [] } = JSON.parse(process.env.OFFLINE ?? '{}')

function answer(prompt, options) {
  const props = options.outputFormat?.schema.properties ?? {}
  if (props.unrelated) return { unrelated: [] }
  if (props.criteria) return { claims, criteria: props.criteria.items.properties.id.enum.map((id) => ({ id, evidence: 'ok', findings: [], score: 3 })) }
  const file = /^Write the finished work to (.+\.md)\. That file/m.exec(prompt)?.[1]
  if (!file) throw new Error('The stand-in for Claude does not know this call.')
  fs.writeFileSync(path.resolve(file), draft)
  return { status: 'delivered', summary: 'Wrote it.', questions: [] }
}

export function query({ prompt, options }) {
  return {
    close() {},
    getContextUsage: async () => ({ memoryFiles: [] }),
    async *[Symbol.asyncIterator]() {
      yield { type: 'system', subtype: 'init' }
      yield { type: 'result', subtype: 'success', is_error: false, session_id: 'offline', result: '', total_cost_usd: 0, modelUsage: {}, structured_output: answer(prompt, options) }
    },
  }
}
export const resolveSettings = async () => ({ effective: {}, sources: [] })
export const filterEscalatingDefaultMode = () => ({})
export const createSdkMcpServer = (server) => server
export const tool = (...args) => args
