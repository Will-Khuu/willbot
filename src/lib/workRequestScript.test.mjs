import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

// AMS Work Requests' script writes to JDE, so these cover when it must not send,
// and when it must not say that nothing was created.
const SCRIPT = path.resolve('marketplace/ams-work-requests/skills/jde-work-requests/scripts/jde_create_wr.py')
const python = ['python3', 'python', 'py'].find((p) => spawnSync(p, ['-c', 'import runpy']).status === 0)
const skip = python ? false : 'Python is not installed'
const run = promisify(execFile)
const CSV = 'Type,Equipment,Description\r\nCorrective,*100,"Seal, leaking"\r\n'

// Skips only the prompt: the password can be typed only in a terminal.
const UPLOAD = `
import pathlib, runpy, sys
m = runpy.run_path(sys.argv[1])
f = pathlib.Path(sys.argv[2])
p = f / "wr.csv"
try:
    print("OK", m["upload"](p, m["load_settings"](f), p.read_bytes(), "user", "secret-pw"))
except m["Failed"] as e:
    print("FAIL", e)
`

async function setUp(t, reply) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'work-requests-'))
  const uploads = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (d) => { body += d }).on('end', () => {
      uploads.push({ url: req.url, body })
      if (!reply) return req.socket.destroy()
      res.writeHead(reply[0]).end(typeof reply[1] === 'string' ? reply[1] : JSON.stringify(reply[1]))
    })
  })
  await new Promise((done) => { server.listen(0, '127.0.0.1', done) })
  t.after(() => { server.close(); fs.rmSync(folder, { recursive: true, force: true }) })
  const settings = { ais_url: `http://127.0.0.1:${server.address().port}`, environment: 'test', orchestration: 'MAKE_WR', allow_http: true }
  const save = (s) => fs.writeFileSync(path.join(folder, 'jde_settings.json'), JSON.stringify(s))
  save(settings)
  fs.writeFileSync(path.join(folder, 'wr.csv'), CSV)
  return {
    folder, uploads, settings, save,
    marked: () => fs.existsSync(path.join(folder, 'wr_sent.txt')),
    upload: async () => (await run(python, ['-c', UPLOAD, SCRIPT, folder])).stdout,
    cli: (...args) => run(python, [SCRIPT, '--folder', folder, ...args]).then((r) => r.stdout, (e) => e.stderr),
  }
}

test('it uploads the file unchanged, reports each row, and refuses to send it again', { skip }, async (t) => {
  const s = await setUp(t, [200, { Summary: '1 created', Results: [{ Row: 2, Status: 'Created' }], jde__status: 'SUCCESS' }])
  assert.match(await s.upload(), /^OK 1 created\r?\n {2}Row 2 Created/)
  assert.equal(s.uploads[0].url, '/jderest/v3/orchestrator/MAKE_WR')
  assert.ok(s.uploads[0].body.includes(CSV))
  assert.match(await s.upload(), /^FAIL wr\.csv was already sent/)
  assert.match(await s.cli(path.join(s.folder, 'wr.csv'), '--window'), /already sent/)
  assert.equal(s.uploads.length, 1)
  for (const name of fs.readdirSync(s.folder)) assert.ok(!fs.readFileSync(path.join(s.folder, name), 'utf8').includes('secret-pw'), name)
})

test('a refused login creates nothing, so the file can be sent again', { skip }, async (t) => {
  const s = await setUp(t, [401, 'no'])
  assert.match(await s.upload(), /^FAIL JDE returned HTTP 401/)
  assert.equal(s.marked(), false)
})

for (const [what, reply] of [['a dropped connection', null], ['a server error', [500, 'boom']], ['a page instead of an answer', [200, '<html>']], ['an answer in another shape', [200, []]], ['an answer without a status', [200, { Results: [{ Row: 2, Status: 'Created' }] }]]]) {
  test(`${what} says work requests may have been created, and blocks a second send`, { skip }, async (t) => {
    const s = await setUp(t, reply)
    assert.match(await s.upload(), /^FAIL [\s\S]*may have been created/)
    assert.equal(s.marked(), true)
  })
}

test('without a terminal it sends nothing', { skip }, async (t) => {
  const s = await setUp(t, [200, {}])
  assert.match(await s.cli(path.join(s.folder, 'wr.csv')), /needs a terminal[\s\S]*Nothing was sent/)
  assert.equal(s.uploads.length, 0)
  assert.equal(s.marked(), false)
})

test('the settings must name the environment and may not hold a password', { skip }, async (t) => {
  const s = await setUp(t, [200, {}])
  assert.match(await s.cli(), /Settings are fine\. MAKE_WR on .* \(test\)/)
  s.save({ ...s.settings, environment: '' })
  assert.match(await s.cli(), /environment must say/)
  s.save({ ...s.settings, password: 'x' })
  assert.match(await s.cli(), /Never put a password in it/)
})
