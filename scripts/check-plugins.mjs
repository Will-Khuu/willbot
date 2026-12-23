// Checks on this computer that Claude Code loads each marketplace plugin and
// opens its playbooks without asking. Makes one small Haiku call per employee
// on your Claude plan. Run it on Windows as well as a Mac before a release.
import os from 'node:os'
import { query } from '@anthropic-ai/claude-agent-sdk'
import { loadLib } from '../src/lib/testing.mjs'

const { listCatalog } = await loadLib('marketplace.ts')
const { sessionPlugins } = await loadLib('pluginOptions.ts')
const { sdkEnv } = await loadLib('env.ts')
const { openedPlaybooks } = await loadLib('evals.ts')

let failed = false
async function check(entry) {
  const asked = []
  const used = []
  let skills = []
  const session = query({
    prompt: `Load the ${entry.id}:playbooks skill, then read the first playbook file it names. Reply with that playbook's title only.`,
    options: {
      ...sessionPlugins({ template: entry.id }),
      cwd: os.tmpdir(),
      model: 'haiku',
      maxTurns: 6,
      persistSession: false,
      settingSources: [],
      systemPrompt: { type: 'preset', preset: 'claude_code' },
      tools: ['Read', 'Skill'],
      env: sdkEnv(),
      canUseTool: async (name, input) => {
        asked.push(`${name} ${JSON.stringify(input)}`)
        return { behavior: 'deny', message: 'Plugin check.' }
      },
    },
  })
  for await (const message of session) {
    if (message.type === 'system' && message.subtype === 'init') skills = message.skills ?? []
    if (message.type === 'assistant') {
      for (const block of message.message.content) if (block.type === 'tool_use') used.push({ name: block.name, input: block.input })
    }
  }
  const problems = [
    ...(skills.includes(`${entry.id}:playbooks`) ? [] : ['its playbooks skill did not load']),
    ...(skills.includes('employee-kit:handoff') ? [] : ['the handoff skill did not load']),
    ...(openedPlaybooks(used).length ? [] : ['it opened no playbook']),
    ...asked.map((call) => `it asked permission for ${call}`),
  ]
  if (problems.length) failed = true
  console.log(`${problems.length ? 'FAIL' : 'ok'}  ${entry.id}${problems.map((p) => `\n      ${p}`).join('')}`)
}

// Four sessions at a time keeps this quick without straining the computer.
const entries = listCatalog()
for (let i = 0; i < entries.length; i += 4) await Promise.all(entries.slice(i, i + 4).map(check))
process.exitCode = failed ? 1 : 0
