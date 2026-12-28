import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { dataPath } from './dataDir'
import { isInside } from './folders'
import { DELIVERABLE } from './graph'
import type { Artifact } from './runs'

// Files a tracked task reads and makes. Each is copied into the run's folder
// and never changed there, so a review always matches the draft it was for.

const MAX_SOURCES = 20
const MAX_FILE_BYTES = 1024 * 1024

const runDir = (runId: string, ...parts: string[]) => dataPath('runs', runId, ...parts)
export const workDir = (runId: string) => runDir(runId, 'work')

export const sha256 = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex')

export function deliverableProblem(name: string): string | null {
  return DELIVERABLE.test(name) ? null : 'The deliverable must be a plain file name ending in .md or .txt, such as "linkedin-post.md".'
}

// Null for anything that isn't text, so nothing unreadable reaches a prompt.
function textOf(data: Buffer): string | null {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(data)
    return text.includes('\0') ? null : text
  } catch {
    return null
  }
}

function keep(dir: string, name: string, data: Buffer): Artifact {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const file = path.join(dir, name)
  fs.writeFileSync(file, data, { mode: 0o600 })
  return { name, path: file, sha256: sha256(data), bytes: data.length }
}

// Throws an Error the assigning employee can read.
export function freezeSources(runId: string, files: readonly string[], maxBytes = MAX_FILE_BYTES): Artifact[] {
  if (files.length > MAX_SOURCES) throw new Error(`At most ${MAX_SOURCES} source files.`)
  const taken = new Set<string>()
  return files.map((file) => {
    if (!path.isAbsolute(file)) throw new Error(`Give the full path of each source file, not ${JSON.stringify(file)}.`)
    const stat = fs.statSync(file, { throwIfNoEntry: false })
    if (!stat?.isFile()) throw new Error(`The source file ${file} doesn't exist.`)
    if (stat.size > maxBytes) throw new Error(`The source file ${file} is over ${maxBytes / MAX_FILE_BYTES} MB.`)
    const data = fs.readFileSync(file)
    if (!textOf(data)?.trim()) throw new Error(`The source file ${file} is empty or isn't text. Save it as Markdown or text first.`)
    const { name: stem, ext } = path.parse(file)
    let name = `${stem}${ext}`
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${stem}-${n}${ext}`
    taken.add(name.toLowerCase())
    return keep(runDir(runId, 'sources'), name, data)
  })
}

// An export is read by code and never goes into a prompt, so it may be larger.
export const MAX_EXPORT_BYTES = 50 * MAX_FILE_BYTES

// What will-bot worked out from a task's sources, for a model to read instead of them.
export const keepEvidence = (runId: string, name: string, text: string): Artifact => keep(runDir(runId, 'evidence'), name, Buffer.from(text))

// Leaves the work folder holding only the draft to start from, whatever a stopped try left there.
export function prepareWork(runId: string, previous: Artifact | null): string {
  const dir = workDir(runId)
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (previous) fs.copyFileSync(previous.path, path.join(dir, previous.name))
  return dir
}

// The file the employee was asked for, or null when it isn't there, is empty or isn't text.
export function keepDraft(runId: string, stepId: string, name: string): Artifact | null {
  try {
    const file = path.join(workDir(runId), name)
    const stat = fs.lstatSync(file)
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return null
    const data = fs.readFileSync(file)
    return textOf(data)?.trim() ? keep(runDir(runId, 'drafts', stepId), name, data) : null
  } catch {
    return null
  }
}

// Joins finished documents into one file. A missing one is said in the file, so
// neither the reviewer nor the user can take it for complete.
export function combineDraft(runId: string, stepId: string, name: string, parts: readonly { goal: string; artifact: Artifact | null }[]): Artifact {
  const texts = parts.map(({ goal, artifact }) => (artifact ? readArtifact(artifact).trim() : `[CONFIRM: this part is missing: ${goal}]`))
  return keep(runDir(runId, 'drafts', stepId), name, Buffer.from(`${texts.join('\n\n')}\n`))
}

export function readArtifact(artifact: Artifact): string {
  const data = fs.readFileSync(artifact.path)
  if (sha256(data) !== artifact.sha256) throw new Error(`${artifact.name} changed after it was saved.`)
  return data.toString('utf8')
}

// Puts the finished file in the employee's drafts folder without replacing
// another one. The same file delivered twice stays one file.
export const deliver = (artifact: Artifact, folder: string): string => deliverText(readArtifact(artifact), artifact.name, folder)

export function deliverText(text: string, fileName: string, folder: string): string {
  const drafts = path.join(folder, 'drafts')
  fs.mkdirSync(drafts, { recursive: true })
  const { name, ext } = path.parse(fileName)
  for (let n = 1; ; n++) {
    const file = path.join(drafts, n === 1 ? fileName : `${name}-${n}${ext}`)
    try {
      fs.writeFileSync(file, text, { flag: 'wx' })
      return file
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
      if (fs.statSync(file).isFile() && sha256(fs.readFileSync(file)) === sha256(text)) return file
    }
  }
}

export function removeRunFiles(runId: string): void {
  fs.rmSync(runDir(runId), { recursive: true, force: true })
}

// The real path, also for a file that doesn't exist yet inside a folder that may be a link.
function realOf(file: string): string {
  try {
    return fs.realpathSync(file)
  } catch {
    const parent = path.dirname(file)
    return parent === file ? file : `${realOf(parent)}${path.sep}${path.basename(file)}`
  }
}

export function within(dirs: readonly string[], file: string): boolean {
  const real = realOf(path.resolve(file))
  return dirs.some((dir) => {
    const root = realOf(dir)
    return real === root || isInside(root, real)
  })
}
