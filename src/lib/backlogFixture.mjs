import fs from 'node:fs'
import path from 'node:path'

// Made-up exports in the format jde_export.py writes. backlog.test.mjs checks
// that format against the real script.

export const ORDERS = fs.readFileSync(new URL('../../scripts/fixtures/backlog/orders.csv', import.meta.url), 'utf8').replaceAll('\r', '')
export const REQUEST = { pull: 'MOCK_WORK_ORDERS', environment: 'synthetic', site: 'North Mill', cutoff: '2026-12-28' }
export const STATUS = {
  verified: 'matches the expected count',
  partial: 'INCOMPLETE OR SUSPECT: JDE says more records exist. Set Maximum Records to 0.',
  'wrong-count': 'INCOMPLETE OR SUSPECT: Expected 17 rows but got 16.',
  unchecked: 'no problem detected, but not checked against a JDE count',
}
const STEM = 'MOCK_WORK_ORDERS_20261228_060000'

// rows: what the guide counts, when that isn't one per line.
export function exportPair({ csv = ORDERS, status = STATUS.verified, rows = csv.trimEnd().split('\n').length - 1, guide = (text) => text } = {}) {
  const columns = csv.split('\n')[0].split(',')
  const text = [
    '# MOCK_WORK_ORDERS', '', 'Synthetic North Mill work orders', '', `- Data file: \`${STEM}.csv\``, '- Pulled: 2026-12-28 06:00 (local time)', '- Source: https://example.invalid',
    '- Environment: synthetic', `- Rows: ${rows}`, `- Completeness: ${status}`, '', '| Column | Type | Blank | Distinct | Examples |', '|---|---|---|---|---|', ...columns.map((c) => `| ${c} | text | 0 | 1 | x |`), '',
  ].join('\n')
  return [{ name: `${STEM}.csv`, text: `\uFEFF${csv}` }, { name: `${STEM}_guide.md`, text: guide(text) }]
}

export function writePair(dir, files) {
  fs.mkdirSync(dir, { recursive: true })
  return files.map(({ name, text }) => {
    const file = path.join(dir, name)
    fs.writeFileSync(file, text)
    return file
  })
}
