import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { ENTRY_ID } from './catalog'
import { checklistFile, reportKind, workflowFile } from './checks'
import { parseWorkflow } from './graph'
import { entryIds, readEntry } from './marketplace'

// Strict checks on what ships to everyone. Tests run them, and `npm run
// release` runs the tests, so a bad entry never reaches users.

const PLUGIN_FILES = new Set(['.claude-plugin', '.mcp.json', 'skills', 'LICENSE'])
const ENTRY_FILES = new Set([...PLUGIN_FILES, 'employee.json', 'avatar.png'])
const ManifestSchema = z.strictObject({ name: z.string(), description: z.string().optional(), version: z.string().optional() })

const EMAIL = /[\w.+-]+@(?!example\.com\b)[\w-]+(\.[\w-]+)*\.[a-z]{2,}\b/i
const HOME = /\/Users\/|\/home\/|[a-z]:\\+Users\\/i

function filesIn(dir: string): string[] {
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name !== '.DS_Store')
    .map((e) => path.join(e.parentPath, e.name))
}

function frontmatter(text: string): string {
  return /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? ''
}

function checkFiles(dir: string, allowed: ReadonlySet<string>): string[] {
  const problems: string[] = []
  for (const name of fs.readdirSync(dir)) {
    if (name !== '.DS_Store' && !allowed.has(name)) problems.push(`${name} is not allowed here (no hooks, commands or agents)`)
  }
  for (const file of filesIn(dir)) {
    if (file.endsWith('.png')) continue
    const text = fs.readFileSync(file, 'utf8')
    const name = path.relative(dir, file)
    if (EMAIL.test(text)) problems.push(`${name} contains an email address`)
    if (HOME.test(text)) problems.push(`${name} contains a home folder path`)
    if (!file.endsWith('.md')) continue
    if (/^hooks:/m.test(frontmatter(text))) problems.push(`${name} declares hooks`)
    if (/!`/.test(text)) problems.push(`${name} runs a command when it loads`)
  }
  return problems
}

export function checkPlugin(dir: string, name: string, allowed: ReadonlySet<string> = PLUGIN_FILES): string[] {
  const problems = checkFiles(dir, allowed)
  try {
    const manifest = ManifestSchema.parse(JSON.parse(fs.readFileSync(path.join(dir, '.claude-plugin', 'plugin.json'), 'utf8')))
    if (manifest.name !== name) problems.push(`plugin.json name must be "${name}"`)
  } catch (e) {
    problems.push(`plugin.json: ${(e as Error).message}`)
  }
  return problems
}

function checkPlaybooks(dir: string): string[] {
  const skill = path.join(dir, 'skills', 'playbooks')
  let text: string
  try {
    text = fs.readFileSync(path.join(skill, 'SKILL.md'), 'utf8')
  } catch {
    return ['skills/playbooks/SKILL.md is missing']
  }
  const problems: string[] = []
  const head = frontmatter(text)
  if (!/^name: playbooks$/m.test(head) || !/^description: \S/m.test(head)) {
    problems.push('SKILL.md needs "name: playbooks" and a description')
  }
  const named = new Set([...text.matchAll(/playbooks\/([\w-]+\.md)/g)].map((m) => m[1]!))
  const folder = path.join(skill, 'playbooks')
  const present = new Set(fs.existsSync(folder) ? fs.readdirSync(folder).filter((f) => f.endsWith('.md')) : [])
  if (present.size === 0) problems.push('it has no playbooks')
  for (const file of named) if (!present.has(file)) problems.push(`SKILL.md names playbooks/${file}, which does not exist`)
  for (const file of present) if (!named.has(file)) problems.push(`SKILL.md never names playbooks/${file}`)
  return problems
}

function checkWorkflows(root: string, dir: string): string[] {
  const read = (folder: string, ext: string) => (fs.existsSync(folder) ? fs.readdirSync(folder).filter((f) => f.endsWith(ext)) : [])
  const skill = path.join(dir, 'skills', 'playbooks')
  const present = read(path.join(skill, 'workflows'), '.json')
  const named = new Set<string>()
  const problems: string[] = []
  for (const playbook of read(path.join(skill, 'playbooks'), '.md')) {
    const text = fs.readFileSync(path.join(skill, 'playbooks', playbook), 'utf8')
    const checklist = checklistFile(text)
    if (checklist !== 'verify.md' && !fs.existsSync(path.join(skill, checklist))) problems.push(`${playbook} names the checklist ${checklist}, which does not exist`)
    try {
      reportKind(text)
    } catch (e) {
      problems.push(`${playbook}: ${(e as Error).message}`)
    }
    const name = workflowFile(text)
    if (name && !present.includes(name)) problems.push(`${playbook} names the workflow ${name}, which does not exist`)
    if (name) named.add(name)
  }
  for (const file of present) {
    if (!named.has(file)) problems.push(`no playbook names the workflow ${file}`)
    const parsed = parseWorkflow(fs.readFileSync(path.join(skill, 'workflows', file), 'utf8'))
    if (!parsed.ok) {
      problems.push(...parsed.problems.map((p) => `${file}: ${p}`))
      continue
    }
    for (const [id, node] of Object.entries(parsed.workflow.nodes)) {
      if (node.type !== 'task') continue
      const member = node.employee ? path.join(root, node.employee) : dir
      if (node.employee && !entryIds(root).includes(node.employee)) problems.push(`${file}: "${id}" goes to "${node.employee}", who is not in the marketplace`)
      else if (node.playbook && !fs.existsSync(path.join(member, 'skills', 'playbooks', 'playbooks', node.playbook))) problems.push(`${file}: "${id}" names the playbook ${node.playbook}, which does not exist`)
    }
  }
  return problems
}

export function checkEntry(root: string, id: string): string[] {
  const dir = path.join(root, id)
  const problems = ENTRY_ID.test(id) ? [] : [`"${id}" is not a valid id`]
  try {
    const { readsFolderOf } = readEntry(root, id)
    if (readsFolderOf && !entryIds(root).includes(readsFolderOf)) problems.push(`readsFolderOf names "${readsFolderOf}", which does not exist`)
  } catch (e) {
    problems.push(`employee.json: ${(e as Error).message}`)
  }
  return [...problems, ...checkPlugin(dir, id, ENTRY_FILES), ...checkPlaybooks(dir), ...checkWorkflows(root, dir)]
}
