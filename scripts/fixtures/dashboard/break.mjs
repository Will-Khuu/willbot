// Breaks something in a running scene, and puts it back:
//   node scripts/fixtures/dashboard/break.mjs dashboard|export|restore --data <folder run.mjs printed>
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'

const { values: { data }, positionals: [what] } = parseArgs({ allowPositionals: true, options: { data: { type: 'string' } } })
if (!data || !['dashboard', 'export', 'restore'].includes(what)) throw new Error('Usage: break.mjs dashboard|export|restore --data <scene folder>')
// Only seed.mjs makes this file, so real data can't be broken by mistake.
const { runs } = JSON.parse(fs.readFileSync(path.join(data, 'scene.json'), 'utf8'))
const kept = path.join(data, 'broken')

// Each broken file is kept as it was, under its own path.
function change(file, edit) {
  const copy = path.join(kept, file)
  if (fs.existsSync(copy)) throw new Error('It is already broken. Restore it first.')
  const text = fs.readFileSync(path.join(data, file), 'utf8')
  fs.mkdirSync(path.dirname(copy), { recursive: true })
  fs.writeFileSync(copy, text)
  fs.writeFileSync(path.join(data, file), edit(text))
}

if (what === 'dashboard') {
  change('items.json', () => '{ not JSON')
  console.log('The tracked items can no longer be read.')
}
if (what === 'export') {
  if (!runs.backlog) throw new Error('This scene has no backlog report.')
  // The task's own copy: will-bot reads the report from that one, never from the file it was given.
  const sources = path.join('runs', runs.backlog, 'sources')
  const csv = fs.readdirSync(path.join(data, sources)).find((f) => f.endsWith('.csv'))
  change(path.join(sources, csv), (text) => `${text.trimEnd().split('\n').slice(0, -1).join('\n')}\n`)
  console.log('The export behind the North Mill report lost its last order.')
}
if (what === 'restore') {
  const files = fs.existsSync(kept) ? fs.readdirSync(kept, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(kept, path.join(e.parentPath, e.name))) : []
  for (const file of files) fs.copyFileSync(path.join(kept, file), path.join(data, file))
  fs.rmSync(kept, { recursive: true, force: true })
  console.log(files.length ? `Put back: ${files.join(', ')}` : 'Nothing was broken.')
}
