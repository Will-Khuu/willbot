import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadLib } from './testing.mjs'

const { CREATE_ROUTINE, DELETE_ROUTINE, guardToolCall, LIST_ROUTINES, LIST_TEAMMATES, MESSAGE_PHONE, MESSAGE_TEAMMATE, ANSWER_TASK, ASSIGN_TASK, REMEMBER, SESSION_SCHEDULER_REASON, UPDATE_ROUTINE } = await loadLib('guard.ts')
const { HR_TOOLS } = await loadLib('hr.ts')

const employees = {
  chief: { name: 'Chief of Staff', paused: false },
  research: { name: 'Research Bot', paused: false },
  builder: { name: 'Builder Bot', paused: true },
}
const lookup = (id) => employees[id] ?? null
const team = new Set(['research', 'builder', 'gone'])
const call = (over) => ({ ownerId: 'chief', team, agentId: undefined, agentType: undefined, toolName: 'Bash', input: {}, ...over })

test('the owner may use any tool; Claude Code decides', () => {
  assert.equal(guardToolCall(call({}), lookup), null)
  assert.equal(guardToolCall(call({ toolName: 'mcp__claude_ai_Gmail__send' }), lookup), null)
})

test('a paused owner is denied', () => {
  assert.match(guardToolCall(call({ ownerId: 'builder', team: new Set() }), lookup), /paused/)
})

test('a deleted owner is denied', () => {
  assert.match(guardToolCall(call({ ownerId: 'nobody', team: new Set() }), lookup), /deleted/)
})

test("a paused team employee's own calls inside the Chief's session are denied", () => {
  assert.match(guardToolCall(call({ agentId: 'a1', agentType: 'builder' }), lookup), /Builder Bot is paused/)
  assert.equal(guardToolCall(call({ agentId: 'a1', agentType: 'research' }), lookup), null)
})

test('a generic subagent acts as the owner', () => {
  assert.equal(guardToolCall(call({ agentId: 'a1', agentType: 'general-purpose' }), lookup), null)
  assert.match(guardToolCall(call({ ownerId: 'builder', team: new Set(), agentId: 'a1', agentType: 'Explore' }), lookup), /paused/)
})

test("the Chief's delegation into a paused or deleted employee is denied", () => {
  for (const toolName of ['Agent', 'Task']) {
    assert.match(guardToolCall(call({ toolName, input: { subagent_type: 'builder' } }), lookup), /paused/)
    assert.match(guardToolCall(call({ toolName, input: { subagent_type: 'gone' } }), lookup), /deleted/)
    assert.equal(guardToolCall(call({ toolName, input: { subagent_type: 'research' } }), lookup), null)
  }
})

test('delegation to a non-employee subagent is left to Claude Code', () => {
  assert.equal(guardToolCall(call({ toolName: 'Agent', input: { subagent_type: 'general-purpose' } }), lookup), null)
})

test('remember is only for the session owner, never a subagent', () => {
  assert.equal(guardToolCall(call({ toolName: REMEMBER }), lookup), null)
  assert.match(guardToolCall(call({ toolName: REMEMBER, agentId: 'a1', agentType: 'Explore' }), lookup), /not a subagent/)
  assert.match(guardToolCall(call({ toolName: REMEMBER, agentId: 'a1', agentType: 'research' }), lookup), /not a subagent/)
})

test('only the session owner may message a teammate, never a subagent', () => {
  assert.equal(guardToolCall(call({ toolName: MESSAGE_TEAMMATE }), lookup), null)
  assert.equal(guardToolCall(call({ ownerId: 'research', team: new Set(), toolName: MESSAGE_TEAMMATE }), lookup), null)
  assert.match(guardToolCall(call({ toolName: MESSAGE_TEAMMATE, agentId: 'a1', agentType: 'Explore' }), lookup), /not a subagent/)
  // A teammate running inside the Chief's session is a subagent too.
  assert.match(guardToolCall(call({ toolName: MESSAGE_TEAMMATE, agentId: 'a1', agentType: 'research' }), lookup), /not a subagent/)
  assert.equal(guardToolCall(call({ toolName: MESSAGE_PHONE }), lookup), null)
  for (const toolName of [ASSIGN_TASK, ANSWER_TASK]) {
    assert.equal(guardToolCall(call({ toolName }), lookup), null)
    assert.match(guardToolCall(call({ toolName, agentId: 'a1', agentType: 'Explore' }), lookup), /not a subagent/)
  }
  assert.match(guardToolCall(call({ toolName: MESSAGE_PHONE, agentId: 'a1', agentType: 'Explore' }), lookup), /not a subagent/)
  assert.equal(guardToolCall(call({ toolName: LIST_TEAMMATES, agentId: 'a1', agentType: 'research' }), lookup), null)
})

test("Claude Code's session schedulers are redirected to routines for every employee", () => {
  for (const toolName of ['CronCreate', 'CronDelete', 'CronList', 'ScheduleWakeup']) {
    assert.equal(guardToolCall(call({ toolName }), lookup), SESSION_SCHEDULER_REASON, toolName)
    assert.equal(guardToolCall(call({ ownerId: 'research', team: new Set(), toolName }), lookup), SESSION_SCHEDULER_REASON, toolName)
    assert.equal(guardToolCall(call({ toolName, agentId: 'a1', agentType: 'research' }), lookup), SESSION_SCHEDULER_REASON, toolName)
  }
  assert.match(SESSION_SCHEDULER_REASON, /mcp__willbot__create_routine/)
  assert.equal(guardToolCall(call({ toolName: 'RemoteTrigger' }), lookup), null)
})

test('routine tools are for the session owner, never a subagent', () => {
  for (const toolName of [LIST_ROUTINES, CREATE_ROUTINE, UPDATE_ROUTINE, DELETE_ROUTINE]) {
    assert.equal(guardToolCall(call({ toolName }), lookup), null, toolName)
    assert.equal(guardToolCall(call({ ownerId: 'research', team: new Set(), toolName }), lookup), null, toolName)
    assert.match(guardToolCall(call({ toolName, agentId: 'a1', agentType: 'general-purpose' }), lookup), /not a subagent/, toolName)
    assert.match(guardToolCall(call({ toolName, agentId: 'a1', agentType: 'research' }), lookup), /not a subagent/, toolName)
  }
})

test('a paused or deleted employee cannot manage routines', () => {
  assert.match(guardToolCall(call({ ownerId: 'builder', team: new Set(), toolName: CREATE_ROUTINE }), lookup), /paused/)
  assert.match(guardToolCall(call({ ownerId: 'nobody', team: new Set(), toolName: CREATE_ROUTINE }), lookup), /deleted/)
})

const hrCall = (toolName, input = {}, over = {}) => guardToolCall(call({ ownerId: 'egg', team: new Set(), toolName, input, ...over }), (id) => (id === 'egg' ? { name: 'Dr Egg', paused: false } : null))

test('Dr Egg can look, ask and remember', () => {
  for (const toolName of [...HR_TOOLS, 'mcp__willbot__team_health', REMEMBER, CREATE_ROUTINE, 'mcp__claude_ai_Gmail__search']) {
    assert.equal(hrCall(toolName), null, toolName)
  }
})

test('Dr Egg cannot run, write, delegate, message a teammate or drive a browser', () => {
  const refused = ['Bash', 'PowerShell', 'Monitor', 'Workflow', 'Write', 'Edit', 'NotebookEdit', 'Agent', 'Task', 'SendMessage', 'SomeFutureTool',
    MESSAGE_TEAMMATE, 'mcp__playwright__browser_navigate', 'mcp__filesystem__write_file']
  for (const toolName of refused) assert.match(hrCall(toolName), /only watches/, toolName)
  assert.match(hrCall('Bash', {}, { agentId: 'a1', agentType: 'Explore' }), /only watches/)
})

test('Dr Egg cannot set a precheck, which is a shell command', () => {
  assert.match(hrCall(CREATE_ROUTINE, { precheck: { command: 'rm x' } }), /precheck/)
  assert.match(hrCall(UPDATE_ROUTINE, { precheck: { command: 'rm x' } }), /precheck/)
  assert.equal(hrCall(UPDATE_ROUTINE, { precheck: null }), null)
})
