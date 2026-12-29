import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { dataPath } from './dataDir'

// A data folder can belong to one client. A file in it says which, made by
// scripts/client-workspace.mjs before the first start. From then on every record
// carries the workspace's id, and one with another id, or none, is never used.
// Only code decides this: no model and no wording of a task has a say.
// Without that file nothing here does anything.

const FILE = 'client-workspace.json'
const WorkspaceSchema = z.object({
  id: z.uuid(),
  client: z.string().trim().min(1),
  // Where this client's exports come from, as their guides name it.
  environments: z.array(z.string()),
  createdAt: z.string(),
})
export type ClientWorkspace = z.infer<typeof WorkspaceSchema>

// A record or folder that isn't this workspace's own.
export class WorkspaceError extends Error {}

const markerIn = (dir: string) => `${dir}${path.sep}${FILE}`

export function currentWorkspace(): ClientWorkspace | null {
  let raw: string
  try {
    raw = fs.readFileSync(markerIn(dataPath()), 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw e
  }
  try {
    return WorkspaceSchema.parse(JSON.parse(raw))
  } catch {
    // Going on without it would treat a client's data as anyone's.
    throw new WorkspaceError(`${FILE} in the data folder can't be read. Restore it before using this will-bot.`)
  }
}

export const currentStamp = (): string | null => currentWorkspace()?.id ?? null

// Claude Code's sign-in, instructions, skills, plugins, hooks, connector settings
// and conversations. A client's own, whatever the shell that started will-bot says.
// Everything that starts Claude Code loads the store, and so this, first.
if (currentWorkspace()) process.env.CLAUDE_CONFIG_DIR = dataPath('claude')

// The first line of every file the store writes in a client's workspace.
const STAMP = /^will-bot workspace (\S+)\n/

export function stampText(text: string): string {
  const stamp = currentStamp()
  return stamp ? `will-bot workspace ${stamp}\n${text}` : text
}

export function unstampText(text: string, file: string): string {
  const found = STAMP.exec(text)
  if ((found?.[1] ?? null) !== currentStamp()) throw new WorkspaceError(`${path.basename(file)} belongs to another client workspace, or to none, so it was not used.`)
  return found ? text.slice(found[0].length) : text
}

// True for anything inside another workspace's data folder, after symlinks.
function isForeign(file: string): boolean {
  let dir: string
  try {
    dir = fs.realpathSync(file)
  } catch {
    // Whoever needs the file says that it is missing.
    return false
  }
  for (; ; dir = path.dirname(dir)) {
    if (fs.existsSync(markerIn(dir))) return dir !== fs.realpathSync(dataPath())
    if (path.dirname(dir) === dir) return false
  }
}

export function assertOwnFolders(folders: readonly string[]): void {
  const foreign = folders.find(isForeign)
  if (foreign !== undefined) throw new WorkspaceError(`${path.basename(foreign)} is inside another client's workspace, so it can't be used here.`)
}

export function assertStamp(stamp: string | null): void {
  if (stamp !== currentStamp()) throw new WorkspaceError('This task belongs to another client workspace, or to none, so nothing was done with it. Cancel it, and start it again from this client\'s own records if it is needed.')
}

// An export names the system it was pulled from in its guide. That is no proof of
// the client, but a system this client doesn't have proves it is the wrong one.
function assertOwnExport(file: string): void {
  const workspace = currentWorkspace()
  if (!workspace || !file.endsWith('_guide.md')) return
  const environment = /^- Environment: (.*)$/m.exec(fs.readFileSync(file, 'utf8'))?.[1]?.trim()
  if (environment === undefined || workspace.environments.includes(environment)) return
  throw new WorkspaceError(`${path.basename(file)} comes from the environment ${JSON.stringify(environment)}, which is not one of this client's. If it is, add it to environments in ${FILE}.`)
}

// Why a task may not go on in this workspace, or null. read loads the records it
// would use, which the store refuses when they are not from here.
export function workspaceProblem(stamps: readonly (string | null)[], folders: readonly string[], files: readonly string[] = [], read: () => unknown = () => {}): string | null {
  try {
    stamps.forEach(assertStamp)
    assertOwnFolders([...folders, ...files])
    files.filter((f) => fs.existsSync(f)).forEach(assertOwnExport)
    read()
    return null
  } catch (e) {
    if (e instanceof WorkspaceError) return e.message
    throw e
  }
}

// Makes the data folder a client's. Only a new one: records already in it can't be told apart.
export function createWorkspace(client: string, environments: readonly string[], now: Date): ClientWorkspace {
  const dir = dataPath()
  const workspace = WorkspaceSchema.parse({ id: randomUUID(), client, environments, createdAt: now.toISOString() })
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (fs.readdirSync(dir).length) throw new WorkspaceError(`${dir} is not empty. Give each client a new folder, and never copy another one's files into it.`)
  if (isForeign(dir)) throw new WorkspaceError(`${dir} is inside another client's workspace.`)
  // Connectors belong to a Claude account, not to a folder, so they start turned off.
  fs.mkdirSync(dataPath('claude'), { mode: 0o700 })
  fs.writeFileSync(dataPath('claude', 'settings.json'), `${JSON.stringify({ disableClaudeAiConnectors: true }, null, 2)}\n`, { mode: 0o600 })
  fs.writeFileSync(markerIn(dir), `${JSON.stringify(workspace, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
  return workspace
}
