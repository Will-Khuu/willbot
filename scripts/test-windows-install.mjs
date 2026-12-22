// Installs, updates, breaks and removes a real will-bot on Windows, with a
// local stand-in for GitHub. It uses its own name, port and folders, so it can
// run beside a real will-bot. Skips only the Claude sign-in.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-install-'))
// A space, because many Windows user names have one.
const home = path.join(work, 'will bot home')
const data = path.join(work, 'data')
const repo = path.join(work, 'repo')
const port = 3070
const label = 'will-bot-test'

const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=test', '-c', 'user.email=test@example.com', ...args], { encoding: 'utf8', maxBuffer: 1e9 }).trim()
execFileSync('git', ['clone', '--quiet', process.cwd(), repo])
// Releases come from GitHub with Unix line endings.
git('config', 'core.autocrlf', 'false')

let released = git('rev-parse', 'HEAD')
const github = http.createServer((req, res) => {
  const sha = /\/tar\.gz\/([0-9a-f]{40})$/.exec(req.url)?.[1]
  if (sha) res.end(execFileSync('git', ['-C', repo, 'archive', '--format=tar.gz', '--prefix=willbot/', sha], { maxBuffer: 1e9 }))
  else res.setHeader('content-type', 'application/json').end(JSON.stringify({ sha: released }))
})
await new Promise((resolve) => github.listen(0, '127.0.0.1', resolve))
const fake = `http://127.0.0.1:${github.address().port}`

const env = {
  ...process.env,
  WILLBOT_HOME: home, WILLBOT_DATA: data, WILLBOT_LABEL: label, WILLBOT_PORT: String(port),
  WILLBOT_API: fake, WILLBOT_ARCHIVE: fake, WILLBOT_OWN_GIT: '1', WILLBOT_ALLOW_ADMIN: '1', WILLBOT_SKIP_SIGN_IN: '1',
}

// Asynchronous, because the stand-in for GitHub answers from this process.
function start(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: 'inherit', ...options })
    child.once('error', reject)
    child.once('exit', resolve)
  })
}
const willBot = (command) => start(`"${path.join(home, 'will-bot.cmd')}" ${command}`, [], { shell: true })
const install = () => start('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `Get-Content -Raw '${path.resolve('install.ps1')}' | iex`])

async function running() {
  try {
    return (await (await fetch(`http://127.0.0.1:${port}/api/version`, { signal: AbortSignal.timeout(5000) })).json()).release
  } catch {
    return null
  }
}
async function until(what, minutes, check) {
  const end = Date.now() + minutes * 60_000
  while (Date.now() < end) {
    if (await check()) return console.log(`ok - ${what}`)
    await sleep(1000)
  }
  throw new Error(`Timed out: ${what}`)
}
const updateLog = () => fs.readFileSync(path.join(home, 'logs', 'updates.log'), 'utf8')
function commit(file, change) {
  const target = path.join(repo, file)
  fs.writeFileSync(target, change(fs.readFileSync(target, 'utf8')))
  git('commit', '--quiet', '-am', file)
  return git('rev-parse', 'HEAD')
}

try {
  const first = released
  await install()
  assert.equal(await running(), first)
  assert.ok(fs.existsSync(data), 'data is outside the program folder')
  const gitDir = path.join(home, 'git', fs.readdirSync(path.join(home, 'git'))[0])
  assert.equal(execFileSync(path.join(gitDir, 'bin', 'sh.exe'), ['-c', 'printf ready'], { encoding: 'utf8' }), 'ready')
  console.log('ok - installs and runs, with its own Git')

  const owner = execFileSync('powershell.exe', ['-NoProfile', '-Command', `(Get-NetTCPConnection -LocalPort ${port} -State Listen).OwningProcess`], { encoding: 'utf8' }).trim()
  execFileSync('taskkill', ['/pid', owner, '/T', '/F'])
  assert.equal(await running(), null)
  await until('comes back after a crash', 1, async () => (await running()) === first)

  await install()
  assert.equal(await running(), first)
  console.log('ok - installing again repairs it')

  const good = commit('README.md', (text) => `${text}\nupdated\n`)
  released = good
  await willBot('update')
  await until('updates', 10, async () => (await running()) === good)

  released = commit('scripts/windows.mjs', (code) => `if (process.argv[2] === 'run') process.exit(1)\n${code}`)
  // The new process takes a moment to start listening for commands.
  await sleep(3000)
  await willBot('update')
  await until('goes back when an update does not start', 12, async () => updateLog().includes('Going back') && (await running()) === good)
  assert.equal(fs.readFileSync(path.join(home, 'bad-release'), 'utf8').trim(), released)

  const listed = execFileSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', '/v', label], { encoding: 'utf8' })
  const atLogin = /REG_SZ\s+(.+)/.exec(listed)[1].trim()
  execFileSync('powershell.exe', ['-NoProfile', '-Command', "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object CommandLine -like '*will bot home*' | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"])
  await until('stops', 1, async () => (await running()) === null)
  // As at login: nothing from this test's environment.
  await start(atLogin, [], { shell: true, env: process.env })
  await until('starts at login with the saved settings', 2, async () => (await running()) === good)

  assert.equal(await willBot('uninstall'), 0)
  assert.equal(await running(), null)
  assert.deepEqual(fs.readdirSync(home), [])
  assert.ok(fs.existsSync(data))
  console.log('ok - uninstall keeps only the data')
} catch (e) {
  for (const name of ['updates.log', 'will-bot.log']) {
    const file = path.join(home, 'logs', name)
    if (fs.existsSync(file)) console.log(`--- ${name}\n${fs.readFileSync(file, 'utf8').slice(-6000)}`)
  }
  throw e
} finally {
  if (fs.existsSync(path.join(home, 'will-bot.cmd'))) await willBot('uninstall')
  github.close()
}
