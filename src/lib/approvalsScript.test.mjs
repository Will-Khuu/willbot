import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

// AMS Approvals' script approves work in JDE, so these cover what it must never
// send, and when it must not say that nothing changed.
const SCRIPT = path.resolve('marketplace/ams-approvals/skills/jde-approvals/scripts/jde_approvals.py')
const python = ['python3', 'python', 'py'].find((p) => spawnSync(p, ['-c', 'import runpy']).status === 0)
const skip = python ? false : 'Python is not installed'
const run = promisify(execFile)

const request = (n, status = '10') => ({ Order_Number: n, Order_Type: 'WR', Status_Code: status, Status_Description: 'x', Equipment_Number: '*0070', Description: `Fault ${n}` })
const REQUESTS = [request(1), request(2), request(3, '20')]
const APPROVE = { Order_Number: 1, Order_Type: 'WR', Decision: 'APPROVE', Reason: '' }
const DENY = { Order_Number: 2, Order_Type: 'WR', Decision: 'DENY', Reason: 'Same as 3' }
const pulled = (rows) => [200, { Requests: rows, jde__status: 'SUCCESS' }]
const decided = (rows, status = 'SUCCESS') => [200, { Results: rows, jde__status: status }]
const GOOD = [{ Order_Number: 1, Order_Type: 'WR', Status: 'Approved' }, { Order_Number: 2, Status: 'Skipped', Reason: 'No longer waiting' }]

// Skips only the prompt: the password can be typed only in a terminal.
const CALL = `
import pathlib, runpy, sys
m = runpy.run_path(sys.argv[1])
f = pathlib.Path(sys.argv[2])
try:
    s = m["load_settings"](f)
    if sys.argv[3] == "pull":
        print("OK", m["pull"](s, f, "2026-12-01", "2026-12-31", "user", "secret-pw"))
    else:
        t = pathlib.Path(sys.argv[3])
        print("OK", m["send"](s, t, m["read_decisions"](s, t), "user", "secret-pw"))
except m["Failed"] as e:
    print("FAIL", e)
`

async function setUp(t, reply = pulled(REQUESTS)) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'approvals-'))
  const calls = []
  const state = { reply }
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (d) => { body += d }).on('end', () => {
      calls.push({ url: req.url, body: JSON.parse(body) })
      if (!state.reply) return req.socket.destroy()
      res.writeHead(state.reply[0]).end(typeof state.reply[1] === 'string' ? state.reply[1] : JSON.stringify(state.reply[1]))
    })
  })
  await new Promise((done) => { server.listen(0, '127.0.0.1', done) })
  t.after(() => { server.close(); fs.rmSync(folder, { recursive: true, force: true }) })
  const settings = { ais_url: `http://127.0.0.1:${server.address().port}`, pull_orchestration: 'GET_WR', decide_orchestration: 'DECIDE_WR', waiting_status: ['10'], allow_http: true }
  const save = (s) => fs.writeFileSync(path.join(folder, 'jde_settings.json'), JSON.stringify(s))
  save(settings)
  const call = async (what) => (await run(python, ['-c', CALL, SCRIPT, folder, what])).stdout
  const pulls = () => (fs.existsSync(path.join(folder, 'approvals')) ? fs.readdirSync(path.join(folder, 'approvals')).map((d) => path.join(folder, 'approvals', d)) : [])
  return {
    folder, calls, state, settings, save, pulls,
    pull: () => call('pull'),
    // Pulls, writes the decisions, then sets what JDE answers to the send.
    decide: async (decisions, answer) => {
      await call('pull')
      const target = pulls()[0]
      fs.writeFileSync(path.join(target, 'decisions.json'), JSON.stringify(decisions))
      state.reply = answer
      return { target, send: () => call(target), marked: () => fs.existsSync(path.join(target, 'sent.txt')) }
    },
    cli: (...args) => run(python, [SCRIPT, '--folder', folder, ...args]).then((r) => r.stdout, (e) => e.stderr),
  }
}

test('a pull saves every request and separates the waiting ones', { skip }, async (t) => {
  const s = await setUp(t)
  assert.match(await s.pull(), /^OK 3 requests from 2026-12-01 to 2026-12-31\. 2 waiting for approval/)
  assert.deepEqual(s.calls, [{ url: '/jderest/v3/orchestrator/GET_WR', body: { From_Date: '2026-12-01', To_Date: '2026-12-31' } }])
  assert.equal(JSON.parse(fs.readFileSync(path.join(s.pulls()[0], 'pull.json'), 'utf8')).requests.length, 3)
  const waiting = fs.readFileSync(path.join(s.pulls()[0], 'waiting.csv'), 'utf8')
  assert.match(waiting, /\*0070/)
  assert.doesNotMatch(waiting, /Fault 3/)
})

for (const [what, reply, says] of [
  ['no list', [200, { jde__status: 'SUCCESS' }], /no list called Requests/],
  ['a failed status', [200, { Requests: REQUESTS, jde__status: 'ERROR' }], /may not be complete/],
  ['a request without a status', pulled([{ Order_Number: 1, Order_Type: 'WR' }]), /has no Status_Code/],
  ['the same request twice', pulled([request(1), request(1)]), /more than once/],
  ['a dropped connection', null, /connection to JDE failed/],
]) {
  test(`a pull with ${what} saves nothing`, { skip }, async (t) => {
    const s = await setUp(t, reply)
    const out = await s.pull()
    assert.match(out, /^FAIL/)
    assert.match(out, says)
    assert.deepEqual(s.pulls(), [])
  })
}

test('a pull warns when the list may be cut off or the waiting status is unknown', { skip }, async (t) => {
  const s = await setUp(t, pulled(Array.from({ length: 100 }, (_, i) => request(i + 1))))
  s.save({ ...s.settings, waiting_status: [] })
  const out = await s.pull()
  assert.match(out, /Some may be missing/)
  assert.match(out, /waiting_status is empty/)
  assert.match(out, /Status 10 x: 100/)
})

test('it sends the decisions with the status from the pull, once', { skip }, async (t) => {
  const s = await setUp(t)
  const d = await s.decide([APPROVE, DENY], decided(GOOD))
  assert.match(await d.send(), /^OK {3}1 WR APPROVE: Approved\r?\n {2}2 WR DENY: Skipped \(No longer waiting\)/)
  assert.deepEqual(s.calls[1], { url: '/jderest/v3/orchestrator/DECIDE_WR', body: { Decisions: [{ ...APPROVE, Expected_Status: '10' }, { ...DENY, Expected_Status: '10' }] } })
  assert.match(await d.send(), /^FAIL The decisions from this pull were already sent/)
  assert.match(await s.cli('send', d.target, '--window'), /already sent/)
  assert.equal(s.calls.length, 2)
  for (const name of fs.readdirSync(d.target)) assert.ok(!fs.readFileSync(path.join(d.target, name), 'utf8').includes('secret-pw'), name)
})

for (const [what, decisions, says] of [
  ['a request that is not in the pull', [{ ...APPROVE, Order_Number: 9 }], /not in this pull/],
  ['a request that was not waiting', [{ ...APPROVE, Order_Number: 3 }], /was not waiting/],
  ['the same request twice', [APPROVE, { ...APPROVE, Decision: 'DENY', Reason: 'x' }], /in the file twice/],
  ['a denial without a reason', [{ ...DENY, Reason: ' ' }], /denial without a reason/],
  ['another decision', [{ ...APPROVE, Decision: 'approve' }], /must be APPROVE or DENY/],
  ['no decisions', [], /at least one decision/],
]) {
  test(`it refuses ${what}`, { skip }, async (t) => {
    const s = await setUp(t)
    const d = await s.decide(decisions, decided(GOOD))
    assert.match(await d.send(), says)
    assert.match(await s.cli('send', d.target, '--window'), says)
    assert.equal(s.calls.length, 1)
    assert.equal(d.marked(), false)
  })
}

test('it refuses a pull from another server', { skip }, async (t) => {
  const s = await setUp(t)
  const d = await s.decide([APPROVE], decided(GOOD))
  s.save({ ...s.settings, ais_url: 'https://other.test' })
  assert.match(await d.send(), /Pull again/)
  assert.equal(d.marked(), false)
})

test('a refused login changes nothing, so the decisions can be sent again', { skip }, async (t) => {
  const s = await setUp(t)
  const d = await s.decide([APPROVE], [401, 'no'])
  assert.match(await d.send(), /^FAIL JDE returned HTTP 401/)
  assert.equal(d.marked(), false)
})

for (const [what, reply] of [
  ['a dropped connection', null],
  ['a server error', [500, 'boom']],
  ['a page instead of an answer', [200, '<html>']],
  ['an answer in another shape', [200, []]],
  ['a failed status', decided(GOOD, 'ERROR')],
  ['a decision without a result', decided([GOOD[0]])],
  ['the opposite of a decision', decided([{ ...GOOD[0], Status: 'Denied' }, GOOD[1]])],
  ['two different results for one request', decided([...GOOD, { ...GOOD[0], Status: 'Failed' }])],
  ['a result for another request', decided([...GOOD, { Order_Number: 8, Status: 'Approved' }])],
]) {
  test(`${what} says decisions may have been saved, and blocks a second send`, { skip }, async (t) => {
    const s = await setUp(t)
    const d = await s.decide([APPROVE, DENY], reply)
    assert.match(await d.send(), /^FAIL [\s\S]*may have been saved/)
    assert.equal(d.marked(), true)
  })
}

test('without a terminal it calls nothing', { skip }, async (t) => {
  const s = await setUp(t)
  assert.match(await s.cli('pull', '2026-12-01', '2026-12-31'), /needs a terminal[\s\S]*Nothing was changed/)
  const d = await s.decide([APPROVE], decided(GOOD))
  assert.match(await s.cli('send', d.target), /needs a terminal/)
  assert.equal(s.calls.length, 1)
  assert.equal(d.marked(), false)
})

test('the settings name two orchestrations and may not hold a password', { skip }, async (t) => {
  const s = await setUp(t)
  assert.match(await s.cli(), /Settings are fine\. GET_WR and DECIDE_WR on .* Waiting status: 10/)
  s.save({ ...s.settings, decide_orchestration: 'GET_WR' })
  assert.match(await s.cli(), /can't be the same/)
  s.save({ ...s.settings, password: 'x' })
  assert.match(await s.cli(), /Never put a password in it/)
})
