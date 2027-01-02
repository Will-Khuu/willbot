import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

// This repo is public, so nothing private may be committed. docs/releasing.md
// says what to keep out. A problem names the file and line, never the value,
// because the log of a pull request's checks is public too.

const ROOT = path.resolve(import.meta.dirname, '../..')

const PRIVATE_FILES = [
  ['a settings file with secrets', /(^|\/)\.env(\.(?!example$)[^/]*)?$/],
  ['a key or certificate', /\.(pem|key|p12|pfx)$/i],
  ['JDE connection settings', /(^|\/)jde_settings\.json$/],
  ['an office document', /\.(xlsx?|docx?|pptx?|pdf)$/i],
  ['a data export', /^(?!scripts\/fixtures\/).*\.(csv|sqlite|db)$/i],
  ['an internal plan', /(^|\/)(company-rollout\.md$|internal\/)/],
]

const PRIVATE_TEXT = [
  ['a key or token', /sk-ant-[\w-]{20}|gh[opsu]_\w{30}|github_pat_\w{30}|AKIA[0-9A-Z]{16}|AIza[\w-]{30}|GOCSPX-[\w-]{20}|xox[bp]-[\w-]{20}|\b\d{8,10}:AA[\w-]{30}/],
  ['a private key', /-----BEGIN [A-Z ]*PRIVATE KEY/],
  ['a link to a private document', /(drive|docs)\.google\.com\/[\w/]*\/(folders|d)\/[\w-]{25}/],
  ['a JDE server address', /ais_url["']?\s*[:=]\s*["']https?:\/\/(?!(your-ais-server|127\.0\.0\.1|localhost|([\w-]+\.)*(example(\.com)?|invalid|test))["':/])\w/],
  ['an email address', /[\w.%+-]+@(?!([\w-]+\.)*(example(\.com)?|invalid|test)(?![\w-])|acme\.io\b|anthropic\.com\b)[\w-]+(\.[\w-]+)*\.(com|org|net|edu|io|ai|co)\b/i],
]

function problems(file, text) {
  const found = PRIVATE_FILES.filter(([, name]) => name.test(file)).map(([what]) => `${file}: ${what}`)
  text.split('\n').forEach((line, i) => {
    for (const [what, pattern] of PRIVATE_TEXT) if (pattern.test(line)) found.push(`${file}:${i + 1}: ${what}`)
  })
  return found
}

test('no tracked file holds anything private', () => {
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean)
  assert.ok(files.includes('package.json'))
  const found = files.filter((file) => fs.existsSync(path.join(ROOT, file))).flatMap((file) => {
    const content = fs.readFileSync(path.join(ROOT, file))
    return problems(file, content.includes(0) ? '' : content.toString('utf8'))
  })
  assert.deepEqual(found, [])
})

// Put together here, so this file doesn't hold what it looks for.
test('the check finds private files and text', () => {
  for (const file of ['.env', 'a/.env.local', 'cert.pem', 'x/jde_settings.json', 'docs/plan.docx', 'orders.csv', 'docs/company-rollout.md', 'docs/internal/costs.md']) {
    assert.equal(problems(file, '').length, 1, file)
  }
  const id = 'a1'.repeat(15)
  for (const text of [
    `sk-ant-${id}`, `ghp_${id}`, `123456789:AA${id}${id}`, `-----BEGIN ${'PRIVATE KEY'}-----`,
    `https://drive.google.com/drive/folders/${id}`, `https://docs.google.com/document/d/${id}/edit`,
    `"ais_url": "https://${'jde'}.somewhere.net"`, `"ais_url": "https://${'jde'}.corp-example.net"`, `someone${'@'}company.com`, `someone${'@'}example-company.com`,
  ]) assert.deepEqual(problems('a.md', `first\n${text}`).map((p) => p.split(': ')[0]), ['a.md:2'], text)
})

test('the check allows made-up examples', () => {
  for (const file of ['.env.example', 'scripts/fixtures/backlog/orders.csv', 'docs/releasing.md']) assert.deepEqual(problems(file, ''), [])
  assert.deepEqual(problems('a.md', 'sam@example.com\n"ais_url": "https://your-ais-server"\nhttps://drive.google.com/drive/folders/<id>'), [])
})
