// Runs and updates a will-bot installed by install.ps1; the Windows counterpart
// of installed.sh and background.sh. Windows has no per-user service that
// restarts a program without administrator rights, so `run` is a small process
// that starts at login, keeps the server up and checks for updates every hour.
// Each version is a complete copy in releases\<commit>, and the file `current`
// names the one that runs. An update builds the new copy beside it, waits until
// no employee is working, then hands over to the new version's `run`. If that
// doesn't answer, the old one takes over again.
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { gitFolder, powershellArgs, powershellEnv } from '../src/lib/windows.ts'
import downloads from './windows-downloads.json' with { type: 'json' }

const REPO = 'Will-Khuu/willbot'
const HOUR = 60 * 60 * 1000
const HOME = process.env.WILLBOT_HOME || path.join(os.homedir(), '.will-bot')
const at = (...parts) => path.join(HOME, ...parts)

const RELEASES = at('releases')
const CURRENT = at('current')
const BAD = at('bad-release')
const SETTINGS = at('settings.json')
const SERVER_LOG = at('logs', 'will-bot.log')
const UPDATE_LOG = at('logs', 'updates.log')
const NODE_DIR = at('node', downloads.node.version)
const GIT_DIR = at('git', downloads.git.version)
const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8').trim()
  } catch {
    return ''
  }
}

// The overrides let a test copy run beside a real will-bot. Setup saves them
// for the next login, when the environment no longer has them.
function readSettings() {
  const saved = JSON.parse(readText(SETTINGS) || '{}')
  const pick = (name, standard) => process.env[name] || saved[name] || standard
  return {
    WILLBOT_LABEL: pick('WILLBOT_LABEL', 'will-bot'),
    WILLBOT_PORT: pick('WILLBOT_PORT', '3000'),
    WILLBOT_API: pick('WILLBOT_API', 'https://api.github.com'),
    WILLBOT_ARCHIVE: pick('WILLBOT_ARCHIVE', 'https://codeload.github.com'),
    WILLBOT_DATA: pick('WILLBOT_DATA', path.join(os.homedir(), 'will-bot-data')),
    // Use will-bot's own Git even when the computer has one.
    WILLBOT_OWN_GIT: pick('WILLBOT_OWN_GIT', ''),
  }
}
const settings = readSettings()
const LABEL = settings.WILLBOT_LABEL
const URL = `http://127.0.0.1:${settings.WILLBOT_PORT}`
// Windows closes a pipe when its process ends, however it ends, so this is both
// the lock that keeps one `run` going and the way to talk to it.
const PIPE = `\\\\.\\pipe\\${LABEL}-${os.userInfo().username}`

class Explained extends Error {}

function log(text) {
  fs.mkdirSync(path.dirname(UPDATE_LOG), { recursive: true })
  fs.appendFileSync(UPDATE_LOG, `${new Date().toISOString()} ${text}\n`)
}

// Antivirus often holds new files for a moment, which makes Windows refuse a rename.
async function rename(from, to) {
  for (let tries = 0; ; tries++) {
    try {
      return fs.renameSync(from, to)
    } catch (e) {
      if (tries === 30) throw e
      await sleep(1000)
    }
  }
}

const remove = (target) => fs.rmSync(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })

function writeFile(file, contents) {
  fs.writeFileSync(`${file}.new`, contents)
  fs.renameSync(`${file}.new`, file)
}

// Output goes to the update log, or its end is thrown when that isn't wanted.
function runLogged(command, args, options = {}) {
  fs.mkdirSync(path.dirname(UPDATE_LOG), { recursive: true })
  const out = fs.openSync(UPDATE_LOG, 'a')
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, stdio: ['ignore', out, out], windowsHide: true })
    child.once('error', reject)
    child.once('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${path.basename(command)} stopped with code ${code}.`))))
  }).finally(() => fs.closeSync(out))
}

async function download(url, file, sha256) {
  const response = await fetch(url, { signal: AbortSignal.timeout(HOUR / 4) })
  if (!response.ok) throw new Error(`${url} answered ${response.status}.`)
  const data = Buffer.from(await response.arrayBuffer())
  if (sha256 && createHash('sha256').update(data).digest('hex') !== sha256) throw new Error(`${url} is damaged.`)
  fs.writeFileSync(file, data)
}

const unpack = (file, dir) =>
  runLogged(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', file, '-C', dir, '--strip-components', '1'])

// Fills `dir` through a partial copy, so an interrupted download is never mistaken for a finished one.
async function ensure(dir, tool, fileName, extract) {
  if (fs.existsSync(dir)) return
  const partial = `${dir}.partial`
  remove(partial)
  fs.mkdirSync(path.join(partial, 'files'), { recursive: true })
  const { url, sha256 } = tool[process.arch === 'arm64' ? 'arm64' : 'x64']
  const file = path.join(partial, fileName)
  await download(url, file, sha256)
  await extract(file, path.join(partial, 'files'))
  await rename(path.join(partial, 'files'), dir)
  remove(partial)
}

const ensureNode = () => ensure(NODE_DIR, downloads.node, 'node.zip', unpack)

const systemGit = () => (settings.WILLBOT_OWN_GIT ? null : gitFolder())

// Employees and routine checks need Git and its shell. Git's own portable
// edition needs no administrator rights.
async function ensureGit() {
  if (systemGit()) return
  await ensure(GIT_DIR, downloads.git, 'git.exe', (file, dir) => runLogged(file, ['-y', `-o${dir}`]))
}

// The user's environment, plus will-bot's Node and Git last on the PATH, so
// employees still get the user's own when there is one.
function toolEnv(first = []) {
  const env = {}
  let userPath = ''
  for (const [name, value] of Object.entries(process.env)) {
    if (name.toLowerCase() === 'path') userPath = value
    else if (!/^(NODE_ENV|NODE_OPTIONS|WILLBOT_.*)$/i.test(name)) env[name] = value
  }
  const last = [NODE_DIR]
  if (!systemGit() && fs.existsSync(GIT_DIR)) {
    last.unshift(path.join(GIT_DIR, 'cmd'))
    env.CLAUDE_CODE_GIT_BASH_PATH = path.join(GIT_DIR, 'bin', 'bash.exe')
  }
  env.Path = [...first, userPath, ...last].filter(Boolean).join(';')
  return env
}

async function latestRelease() {
  const response = await fetch(`${settings.WILLBOT_API}/repos/${REPO}/commits/release`, { signal: AbortSignal.timeout(30_000) })
  const { sha } = await response.json()
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('GitHub sent an unexpected answer.')
  return sha
}

// Built in its final folder, because a build on Windows holds links that break
// when the folder is renamed. The `ready` file marks a finished one.
async function prepare(sha) {
  const dir = path.join(RELEASES, sha)
  const ready = path.join(dir, 'ready')
  if (fs.existsSync(ready)) return
  const file = `${dir}.tar.gz`
  remove(dir)
  fs.mkdirSync(dir, { recursive: true })
  await download(`${settings.WILLBOT_ARCHIVE}/${REPO}/tar.gz/${sha}`, file)
  await unpack(file, dir)
  remove(file)
  // The new release's own script builds it, so a release can change how it is built.
  await runLogged(process.execPath, [path.join(dir, 'scripts', 'windows.mjs'), 'build', dir], {
    env: { ...process.env, ...settings, WILLBOT_HOME: HOME },
  })
  fs.writeFileSync(ready, '')
}

async function build(dir) {
  await ensureNode()
  await ensureGit()
  const node = path.join(NODE_DIR, 'node.exe')
  const npm = path.join(NODE_DIR, 'node_modules', 'npm', 'bin', 'npm-cli.js')
  const options = { cwd: dir, env: toolEnv([NODE_DIR]) }
  await runLogged(node, [npm, 'ci', '--no-audit', '--no-fund', '--loglevel=error'], options)
  await runLogged(node, [npm, 'run', 'build'], options)
}

async function version() {
  try {
    return await (await fetch(`${URL}/api/version`, { signal: AbortSignal.timeout(10_000) })).json()
  } catch {
    return null
  }
}

// Up means this release answers, not another one.
async function waitUntilUp(sha) {
  const end = Date.now() + 90_000
  while (Date.now() < end) {
    if ((await version())?.release === sha) return true
    await sleep(1000)
  }
  return false
}

function killTree(pid) {
  try {
    execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
  } catch {
    // It had already exited.
  }
}

// Starts the current release's `run`. It goes through PowerShell because
// Windows ends a process's own children with it, and this one must outlive us.
function launch() {
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', at('will-bot.ps1'), 'start']
  // A file, not a pipe: the new process inherits the output and would hold a pipe open.
  const answer = at('logs', `start-${process.pid}.txt`)
  const out = fs.openSync(answer, 'w')
  try {
    execFileSync('powershell.exe', args, { stdio: ['ignore', out, 'ignore'], windowsHide: true, env: { ...powershellEnv(), ...settings } })
  } finally {
    fs.closeSync(out)
  }
  const pid = Number(readText(answer))
  try {
    remove(answer)
  } catch {}
  return pid
}

// The files that find the current release. Setup writes them, and each new release refreshes them.
function writeCommands() {
  writeFile(at('will-bot.ps1'), fs.readFileSync(path.join(import.meta.dirname, 'will-bot.ps1')))
  writeFile(at('will-bot.cmd'), '@setlocal & set "PSModulePath=" & powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0will-bot.ps1" %* & exit /b\r\n')
}

// Sends one word to the running `run`; null when there is none.
function tell(word) {
  return new Promise((resolve) => {
    let answer = ''
    const socket = net.connect(PIPE, () => socket.write(word))
    socket.on('data', (chunk) => (answer += chunk))
    socket.on('error', () => resolve(answer || null))
    socket.on('close', () => resolve(answer || null))
  })
}

async function run() {
  const release = readText(CURRENT)
  let server = null
  let stopping = false
  let updating = false

  const startServer = () => {
    const out = fs.openSync(SERVER_LOG, 'a')
    const dir = path.join(RELEASES, release)
    server = spawn(
      path.join(NODE_DIR, 'node.exe'),
      [path.join(dir, 'node_modules', 'next', 'dist', 'bin', 'next'), 'start', '-H', '127.0.0.1', '-p', settings.WILLBOT_PORT],
      { cwd: dir, env: { ...toolEnv(), WILLBOT_DATA: settings.WILLBOT_DATA }, stdio: ['ignore', out, out], windowsHide: true },
    )
    fs.closeSync(out)
    let ended = false
    const restart = () => {
      if (ended) return
      ended = true
      if (!stopping) setTimeout(() => stopping || startServer(), 10_000)
    }
    server.once('error', restart)
    server.once('exit', restart)
  }
  const stopServer = () => {
    stopping = true
    if (server?.pid) killTree(server.pid)
  }

  const pipe = net.createServer((socket) => {
    socket.on('error', () => {})
    socket.once('data', (word) => {
      const asked = String(word)
      if (asked === 'update') void update()
      if (asked === 'stop') stopServer()
      socket.end('ok', () => asked === 'stop' && process.exit(0))
    })
  })
  const listen = () => new Promise((resolve, reject) => pipe.once('error', reject).listen(PIPE, resolve))

  const update = async () => {
    if (updating) return
    updating = true
    try {
      await updateTo(await latestRelease())
    } catch (e) {
      log(`Could not update: ${e.message} Still running ${release}; will try again.`)
    } finally {
      updating = false
    }
  }

  const updateTo = async (latest) => {
    if (latest === release || latest === readText(BAD)) return
    log(`Preparing ${latest}`)
    await prepare(latest)
    for (let waited = 0; (await version())?.busy; waited++) {
      if (waited === 0) log('Waiting for employees to finish.')
      await sleep(15_000)
    }
    // Employees may have kept working for hours, and a newer release may be out.
    if (stopping) return

    stopServer()
    await new Promise((resolve) => pipe.close(resolve))
    writeFile(CURRENT, latest)
    let next = 0
    try {
      next = launch()
      if (await waitUntilUp(latest)) {
        for (const name of fs.readdirSync(RELEASES)) {
          // A file still in use stays until the next update.
          if (name !== latest && name !== release) try { remove(path.join(RELEASES, name)) } catch {}
        }
        log(`Updated to ${latest}`)
        process.exit(0)
      }
    } catch (e) {
      log(e.message)
    }
    log(`${latest} did not start. Going back to ${release}.`)
    if (next) killTree(next)
    writeFile(BAD, latest)
    writeFile(CURRENT, release)
    await listen()
    stopping = false
    startServer()
  }

  try {
    await listen()
  } catch {
    throw new Explained('will-bot is already running.')
  }
  fs.mkdirSync(path.dirname(SERVER_LOG), { recursive: true })
  writeCommands()
  startServer()
  setInterval(update, HOUR)
}

// Claude Code comes with will-bot, so the sign-in works before anything else is installed.
function signIn(release) {
  if (process.env.WILLBOT_SKIP_SIGN_IN) return
  const claude = path.join(RELEASES, release, 'node_modules', '@anthropic-ai', `claude-agent-sdk-win32-${process.arch}`, 'claude.exe')
  const env = toolEnv()
  delete env.ANTHROPIC_API_KEY
  delete env.ANTHROPIC_AUTH_TOKEN
  const signedIn = () => {
    try {
      execFileSync(claude, ['auth', 'status'], { env, stdio: 'ignore' })
      return true
    } catch {
      return false
    }
  }
  if (signedIn()) return
  console.log('\nSign in to Claude with your company account. Your browser will open.')
  try {
    execFileSync(claude, ['auth', 'login'], { env, stdio: 'inherit' })
  } catch {}
  if (!signedIn()) throw new Explained('Not signed in to Claude yet. Paste the install line again to finish.')
}

function startAtLogin() {
  const command = `powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "${at('will-bot.ps1')}" start`
  execFileSync('reg', ['add', RUN_KEY, '/v', LABEL, '/t', 'REG_SZ', '/d', command, '/f'], { stdio: 'ignore' })
}

async function setup() {
  if (!path.isAbsolute(settings.WILLBOT_DATA)) throw new Explained('WILLBOT_DATA must be an absolute path.')
  let latest
  try {
    latest = await latestRelease()
  } catch {
    throw new Explained('Could not reach GitHub. Check your internet connection and try again.')
  }
  const before = readText(CURRENT)
  // Stopped first, so its hourly update can't build the same release at the same time.
  const wasRunning = await tell('stop')
  if (wasRunning) await sleep(2000)
  if (await version()) throw new Explained(`Another will-bot is already using port ${settings.WILLBOT_PORT}. Stop it first.`)

  console.log('Setting up will-bot. This takes a few minutes.')
  try {
    await prepare(latest)
  } catch (e) {
    log(e.stack)
    if (wasRunning && before) launch()
    throw new Explained(`Setup failed. Send William this file: ${UPDATE_LOG}`)
  }
  // Installing again is also how someone retries a release that failed before.
  remove(BAD)
  writeFile(CURRENT, latest)
  writeFile(SETTINGS, JSON.stringify(settings, null, 2))
  writeCommands()
  signIn(latest)
  startAtLogin()
  launch()
  if (!(await waitUntilUp(latest))) throw new Explained(`will-bot did not start. Send William this file: ${SERVER_LOG}`)
  console.log(`\nwill-bot is ready: ${URL}\nIt starts when you log in and updates itself.`)
  if (!process.env.WILLBOT_SKIP_SIGN_IN) execFileSync('powershell.exe', powershellArgs(`Start-Process '${URL}'`), { stdio: 'ignore', env: powershellEnv() })
}

async function status() {
  const running = await version()
  console.log(running ? `Running version ${running.version}${running.busy ? ', employees are working' : ''}` : 'Not running.')
  console.log(`release = ${readText(CURRENT)}\ndata = ${settings.WILLBOT_DATA}`)
}

function logs() {
  for (const file of [SERVER_LOG, UPDATE_LOG]) {
    console.log(`--- ${file}\n${readText(file).split('\n').slice(-40).join('\n')}`)
  }
}

async function requestUpdate() {
  if (!(await tell('update'))) throw new Explained('will-bot is not running. Start it with: will-bot start')
  console.log('Checking for an update. It installs when no employee is working.')
}

// will-bot.ps1 deletes the program files once this process has ended.
async function uninstall() {
  if (await tell('stop')) await sleep(2000)
  for (const args of [['delete', RUN_KEY, '/v', LABEL, '/f'], ['delete', 'HKCU\\Software\\Classes\\AppUserModelId\\will-bot', '/f']]) {
    try {
      execFileSync('reg', args, { stdio: 'ignore' })
    } catch {
      // It was not there.
    }
  }
  console.log(`will-bot is removed. Your chats and employees' files are still in ${settings.WILLBOT_DATA}`)
}

const commands = { setup, build, run, status, logs, update: requestUpdate, uninstall }
const [name, ...args] = process.argv.slice(2)
if (!Object.hasOwn(commands, name ?? '')) {
  console.error('Usage: will-bot start | update | status | logs | uninstall')
  process.exit(2)
}
try {
  await commands[name](...args)
} catch (e) {
  if (e instanceof Explained) console.error(e.message)
  else {
    log(e.stack)
    console.error(e)
  }
  process.exitCode = 1
}
