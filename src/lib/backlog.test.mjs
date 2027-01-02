import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { crc32 } from 'node:zlib'
import { test } from 'node:test'
import { exportPair, ORDERS, REQUEST, STATUS } from './backlogFixture.mjs'
import { loadLib } from './testing.mjs'

const { checkBacklog, keepFollowUps, loadBacklog, pageOf, mappingFor, parseCsv, totalsOf, tryRules, writeBacklog } = await loadLib('backlog.ts')

const request = (over = {}) => ({ kind: 'work-order-backlog', ...REQUEST, rules: mappingFor(REQUEST, []).version, ...over })
const load = (files = exportPair(), over) => loadBacklog(request(over), files)
const good = (files, over) => {
  const loaded = load(files, over)
  assert.ok(loaded.ok, loaded.reasons?.join(' '))
  return loaded.backlog
}
const held = (files, pattern, over) => {
  const loaded = load(files, over)
  assert.equal(loaded.ok, false)
  assert.equal(loaded.backlog, undefined)
  assert.match(loaded.reasons.join(' '), pattern)
}
const swap = (from, to) => {
  assert.ok(ORDERS.includes(from), from)
  return ORDERS.replace(from, () => to)
}
const row = (report, name) => report.split('\n').find((l) => l.startsWith(`| ${name} |`))
const ids = (orders) => orders.map((o) => o.id)

test('the verified export gives the expected totals and orders', () => {
  const backlog = good()
  assert.deepEqual([totalsOf(backlog.open).count, totalsOf(backlog.open).hours], [14, 84])
  const report = writeBacklog(backlog)
  const expected = {
    Outstanding: '14 | 84', Overdue: '5 | 39 | 1847, 1848, 1842, 1849, 1850', 'Due today': '2 | 6 | 1845, 1853', 'Due later': '6 | 36 | 1846, 1851, 1855, 1852, 1857, 1854', 'Missing due date': '1 | 3 | 1843',
    'Overdue and ready': '2 | 9 | 1842, 1849', 'Overdue and blocked': '2 | 23 | 1847, 1848', 'Overdue and in progress': '1 | 7 | 1850',
    'Stage: Ready': '6 | 29', 'Stage: Blocked': '4 | 37', 'Stage: In progress': '2 | 9', 'Stage: Planning': '2 | 9', 'Crew: Mechanical': '6 | 53', 'Crew: Electrical': '4 | 19', 'Crew: Controls': '4 | 12',
    'Age: 0 to 7 days': '3 |', 'Age: 8 to 30 days': '7 |', 'Age: 31 to 60 days': '3 |', 'Age: 61 days or more': '1 |',
  }
  for (const [name, cells] of Object.entries(expected)) assert.ok(row(report, name).startsWith(`| ${name} | ${cells}`), row(report, name))
  assert.match(report, /Of 5 overdue orders, 2 are ready for scheduling: 9 remaining labor hours\./)
  assert.match(report, /Left out: 2 completed or cancelled \(1844, 1856\)/)
  assert.match(report, /Made-up example data/)
  assert.deepEqual([...report.matchAll(/^- \*\*WO (\d+)/gm)].map((m) => m[1]), ['1842', '1849', '1847', '1848', '1850', '1843'])
  assert.equal(checkBacklog(backlog, report).pass, true)
})

for (const label of ['partial', 'wrong-count']) {
  test(`the ${label} export is held, though its CSV is the same`, () => held(exportPair({ status: STATUS[label] }), /may be missing records/))
}

test('an export without a count from JDE gives the same report, and says so', () => {
  const report = (status) => writeBacklog(good(exportPair({ status })))
  const [checked, unchecked] = [report(STATUS.verified), report(STATUS.unchecked)]
  const source = (text) => text.split('\n').filter((l) => l.includes('Completeness')).join()
  assert.match(source(checked), /matches the expected count, 16 records/)
  assert.match(source(unchecked), /no sign of missing records, 16 records\. Not compared with a count from JDE/)
  const rest = (text) => text.split('\n').filter((l) => !l.includes('Completeness'))
  assert.deepEqual(rest(unchecked), rest(checked))
})

test("the real exporter's files are read the same way", (t) => {
  const python = ['python3', 'python', 'py'].find((p) => spawnSync(p, ['-c', 'import runpy']).status === 0)
  if (!python) return t.skip('Python is not installed')
  const root = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wb-backlog-')), 'cases')
  execFileSync(python, ['scripts/fixtures/backlog/make_cases.py', root], { stdio: 'pipe' })
  const files = (label) => {
    const dir = path.join(root, label, 'jde_data')
    return fs.readdirSync(dir).filter((f) => f.startsWith('MOCK_')).map((name) => ({ name, text: fs.readFileSync(path.join(dir, name), 'utf8') }))
  }
  for (const label of ['verified', 'unchecked']) assert.equal(good(files(label)).open.length, 14)
  for (const label of ['partial', 'wrong-count']) held(files(label), /may be missing records/)
  fs.rmSync(path.dirname(root), { recursive: true, force: true })
})

test('a missing, mismatched or unclear guide is held', () => {
  const [csv, guide] = exportPair()
  held([csv], /0 guide files/)
  held([csv, guide, { name: 'other.csv', text: 'a' }], /2 CSV/)
  held([{ ...csv, name: 'MOCK_WORK_ORDERS_20261227_060000.csv' }, guide], /different CSV file/)
  const line = (from, to) => exportPair({ guide: (g) => g.replace(from, to) })
  held(line('- Rows: 16', '- Rows: 15'), /counts 15 rows, but the CSV has 16/)
  held(line('- Rows: 16\n', ''), /no "Rows" line/)
  held(line('- Rows: 16', '- Rows: 16\n- Rows: 16'), /more than one "Rows"/)
  held(line('Environment: synthetic', 'Environment: production'), /comes from the environment "production"/)
  held(line('06:00', '07:00'), /pull time/)
  held(line('# MOCK_WORK_ORDERS', '# OTHER'), /not for the pull/)
  held(line('| crew |', '| team |'), /columns in the guide and the CSV differ/)
  held(line('`MOCK_WORK_ORDERS_20261228_060000.csv`', '`../../secret.csv`'), /different CSV file/)
  held(line(STATUS.verified, `${STATUS.verified}, mostly`), /may be missing records/)
})

test('a pull, site or rules nobody confirmed are held', () => {
  held(undefined, /no confirmed rules/, { site: 'South Mill' })
  held(undefined, /no confirmed rules/, { environment: 'production' })
  held(undefined, /rules for this report changed/, { rules: 'demo-0' })
})

test('unclear orders are held with the order named', () => {
  const cases = [
    [swap('1843,', '1842,'), /WO 1842 is there more than once, in records 1 and 2/],
    [swap('P1,Ready,,2026-11-14', 'P1,Waiting,,2026-11-14'), /WO 1842 \(record 1\) has the unknown status "Waiting"/],
    [swap('Ready,,2026-11-14', 'constructor,,2026-11-14'), /unknown status/],
    [swap('Bearing kit', ''), /WO 1847 .* blocked, but gives no reason/],
    [swap('Ready,,2026-11-14', 'Ready,Spare part,2026-11-14'), /WO 1842 .* also has the hold reason/],
    [swap('2026-12-21,6', '2026-02-30,6'), /WO 1842 .* invalid due date/],
    [swap('2026-12-21,6', '12/21/2026,6'), /invalid due date/],
    [swap('2026-11-14', ''), /no valid opening date/],
    [swap('2026-11-14', '2026-12-29'), /opened after the cutoff/],
    [swap('2026-12-21,6', '2026-12-21,six'), /invalid remaining hours/],
    [swap('2026-12-21,6', '2026-12-21,-6'), /invalid remaining hours/],
    [swap('P1,Ready', 'P9,Ready'), /unknown priority/],
    [swap('2026-12-21,6', '2026-12-21'), /too many or too few values: 1/],
    [swap('id,asset', 'number,asset'), /column "id" is missing/],
  ]
  for (const [csv, pattern] of cases) held(exportPair({ csv }), pattern)
})

test('missing hours leave the total unknown and name the orders', () => {
  const report = writeBacklog(good(exportPair({ csv: swap('2026-12-24,3', '2026-12-24,') })))
  assert.match(row(report, 'Overdue and ready'), /Unknown\. 6 known, none given for 1849/)
  assert.match(row(report, 'Outstanding'), /Unknown\. 81 known, none given for 1849/)
  assert.match(report, /6 known remaining labor hours, with none given for 1849/)
})

test('row order, extra columns and messy closed orders change nothing', () => {
  const [head, ...rows] = ORDERS.trimEnd().split('\n')
  const facts = (b) => b.open.map(({ record: _, ...o }) => o)
  assert.deepEqual(facts(good(exportPair({ csv: `${[head, ...rows.toReversed()].join('\n')}\n` }))), facts(good()))
  assert.deepEqual(facts(good(exportPair({ csv: `${[`${head},plant,note`, ...rows.map((r) => `${r},M30,x`)].join('\n')}\n` }))), facts(good()))
  assert.deepEqual(facts(good(exportPair({ csv: swap('2026-11-05,2026-12-10,0', '?,?,?') }))), facts(good()))
})

test('quoted text, leading zeros and markup in the data are kept as text', () => {
  const csv = swap('1842,P-204,Replace feed pump seal', '01842,P-204,"Replace ""A"", <b>pump</b> | [x](http://a.b)\r\nseal"')
  const backlog = good(exportPair({ csv, rows: 16 }))
  const order = backlog.open.find((o) => o.id === '01842')
  assert.equal(order.work, 'Replace "A", <b>pump</b> | [x](http://a.b) seal')
  const report = writeBacklog(backlog)
  assert.ok(row(report, '01842').includes('\\<b\\>pump\\</b\\> \\| \\[x\\]'))
  assert.equal(checkBacklog(backlog, report).pass, true)
  assert.deepEqual(parseCsv('a,"b\n""c""",\r\n1,,'), [['a', 'b\n"c"', ''], ['1', '', '']])
  assert.equal(parseCsv('a,"b'), null)
  assert.equal(parseCsv('a,"b"c'), null)
})

test('an export with only closed orders is a real zero', () => {
  const csv = ORDERS.split('\n').filter((l) => /^id|Completed|Cancelled/.test(l)).join('\n') + '\n'
  const backlog = good(exportPair({ csv }))
  const report = writeBacklog(backlog)
  assert.match(report, /No open order is overdue\.\*\* 0 are open/)
  assert.match(row(report, 'Outstanding'), /\| 0 \| 0 \| None \|/)
  assert.equal(checkBacklog(backlog, report).pass, true)
  assert.equal(checkBacklog(backlog, report.replace('No open order is overdue or missing', 'WO 1 is overdue or missing')).pass, false)
})

const backlog = good()
const report = writeBacklog(backlog)
const change = (from, to) => {
  assert.ok(report.includes(from), from)
  return report.replace(from, () => to)
}
const A1842 = 'Review for scheduling with Mechanical.'

test('a draft may reorder the follow-ups and add notes from the same order', () => {
  const [a, b] = ['- **WO 1842**: Review for scheduling with Mechanical.', '- **WO 1849**: Review for scheduling with Controls.']
  const draft = change(`${a}\n${b}`, `${b}\n${a} It is 7 days late, needs 6 remaining hours, is P1 and was due December 21 (2026-12-21).`)
  assert.deepEqual(checkBacklog(backlog, draft).findings, [])
  assert.equal(checkBacklog(backlog, draft.replaceAll('\n', '\r\n')).pass, true)
})

test('anything that does not match the export fails', () => {
  const bad = {
    'a changed total': change('| Overdue | 5 | 39 |', '| Overdue | 6 | 39 |'),
    'a swapped order': change('**WO 1842**', '**WO 1843**'),
    'an invented order': change('**WO 1842**', '**WO 9999**'),
    'an added order': change('- **WO 1849**', '- **WO 9999**: Review for scheduling with Controls.\n- **WO 1849**'),
    'a missing order': change('- **WO 1843**: Ask for a due date.', ''),
    'a changed action': change(A1842, 'Schedule it today with Mechanical.'),
    'a made-up number': change(A1842, `${A1842} It needs 12 hours.`),
    'the right number for the wrong thing': change(A1842, `${A1842} It needs 7 hours.`),
    'a wrong date': change(A1842, `${A1842} It was due December 20.`),
    'a bare number': change(A1842, `${A1842} Give it 6 people.`),
    'a number in words': change(A1842, `${A1842} It needs twelve hours.`),
    'another order in a note': change(A1842, `${A1842} Do it with WO 1849.`),
    'another stage': change('hold: Bearing kit.', 'hold: Bearing kit. It is ready now.'),
    'another crew': change(A1842, `${A1842} Ask Electrical to help.`),
    'a link': change(A1842, `${A1842} See https://example.com`),
    'text added at the end': `${report}\nAll clear.`,
    'a missing section': change('## Totals', '## Numbers'),
    'an empty file': '',
  }
  for (const [what, draft] of Object.entries(bad)) assert.equal(checkBacklog(backlog, draft).pass, false, what)
})

test('a revision keeps the follow-ups and restores everything else', () => {
  const draft = change(A1842, `${A1842} It is P1.`).replace('| Overdue | 5 |', '| Overdue | 6 |')
  assert.equal(keepFollowUps(report, draft), change(A1842, `${A1842} It is P1.`))
  assert.equal(keepFollowUps(report, 'nothing usable'), report)
})

test('a long list of follow-ups is cut, and says so', () => {
  const [head] = ORDERS.split('\n')
  const csv = [head, ...Array.from({ length: 30 }, (_, i) => `${i + 1},A,Fix it,Mechanical,P2,Ready,,2026-12-01,2026-12-20,1`)].join('\n') + '\n'
  const many = good(exportPair({ csv }))
  const text = writeBacklog(many)
  assert.equal(text.match(/^- \*\*WO/gm).length, 15)
  assert.match(text, /15 more overdue or undated orders are under Open orders/)
  assert.equal(checkBacklog(many, text).pass, true)
  assert.deepEqual(ids(many.open).slice(0, 3), ['1', '2', '3'])
})

// The page's own script, run without a browser.
const PAGE = fs.readFileSync('report-pages/work-order-backlog.html', 'utf8')
const script = PAGE.slice(PAGE.lastIndexOf('<script>') + 8, PAGE.lastIndexOf('</script>'))
const inPage = (code, given = {}) => vm.runInNewContext(`${script}\n;(${code})`, { TextEncoder, ...given })
const pageData = pageOf(backlog, change('- **WO 1842**: ' + A1842, '- **WO 1842**: ' + A1842 + ' It is P1.'))

// Reads the files in an uncompressed zip, checking each checksum.
function unzip(bytes) {
  const buffer = Buffer.from(bytes)
  const files = {}
  for (let at = 0; buffer.readUInt32LE(at) === 0x04034b50;) {
    const [crc, size, name] = [buffer.readUInt32LE(at + 14), buffer.readUInt32LE(at + 18), buffer.readUInt16LE(at + 26)]
    const data = buffer.subarray(at + 30 + name, at + 30 + name + size)
    assert.equal(crc32(data), crc)
    files[buffer.toString('utf8', at + 30, at + 30 + name)] = data.toString('utf8')
    at += 30 + name + size
  }
  return files
}

test('the page shows the same numbers as the checked report', () => {
  assert.deepEqual(pageData.cards.map((c) => [c.label, c.count, c.hours]), [['Outstanding', 14, '84 labor hours'], ['Overdue', 5, '39 labor hours'], ['Due today', 2, '6 labor hours'], ['Ready', 6, '29 labor hours'], ['Blocked', 4, '37 labor hours'], ['No due date', 1, '3 labor hours']])
  assert.equal(pageData.lead, 'Of 5 overdue orders, 2 are ready for scheduling: 9 remaining labor hours. The others: 2 blocked, 1 in progress.')
  assert.deepEqual(pageData.followUps[0], { id: '1842', action: A1842, note: 'It is P1.' })
  assert.equal(pageData.followUps.length, 6)
  // Each card counts what clicking it shows.
  for (const card of pageData.cards) assert.equal(inPage('select(orders, { group })', { orders: pageData.orders, group: card.key }).length, card.count, card.label)
})

test('filters, search and sorting pick the right orders', () => {
  const pick = (over) => [...inPage('select(orders, over)', { orders: pageData.orders, over })].map((o) => o.id)
  assert.deepEqual(pick({ group: 'overdue', stage: 'Ready' }), ['1842', '1849'])
  assert.deepEqual(pick({ crew: 'Electrical', priority: 'P1' }), ['1845'])
  assert.deepEqual(pick({ age: '61-' }), ['1847'])
  assert.deepEqual(pick({ search: 'pump mech' }), ['1842', '1852'])
  assert.deepEqual(pick({ sort: 'hours', down: true }).slice(0, 2), ['1847', '1851'])
  assert.equal(pick({}).at(-1), '1843')
  assert.equal(pick({ down: true }).at(-1), '1843')
})

test('the Excel file holds the orders shown, as numbers, dates and plain text', () => {
  const orders = pageData.orders.map((o) => (o.id === '1842' ? { ...o, id: '01842', work: '=HYPERLINK("http://a.b") <x> & \u0001y' } : o))
  const files = unzip(inPage("workbook(sheetsFor(data, select(data.orders, { group: 'overdue' }), 'Overdue'))", { data: { ...pageData, orders } }))
  assert.deepEqual([...files['xl/workbook.xml'].matchAll(/sheet name="([^"]+)"/g)].map((m) => m[1]), ['Orders', 'Follow-ups', 'Totals', 'Source'])
  const sheet = files['xl/worksheets/sheet1.xml']
  assert.equal(sheet.match(/<row /g).length, 6)
  assert.match(sheet, />01842</)
  assert.match(sheet, /=HYPERLINK\(&quot;http:\/\/a\.b&quot;\) &lt;x&gt; &amp; y/)
  assert.ok(!sheet.includes('<f>'))
  // 2026-12-21 as Excel counts days, and 6 hours as a number.
  assert.match(sheet, /<v>46377<\/v>/)
  assert.match(sheet, /<c r="M4" s="0"><v>6<\/v><\/c>/)
  assert.match(files['xl/worksheets/sheet4.xml'], /5 of 14 open orders, filtered by Overdue/)
})

// Rules for a pull that looks like a real JDE one: other headings, JDE dates,
// codes, two sites, two order types, and no column for a hold reason.
const M30 = {
  pull: 'MOCK_WORK_ORDERS', environment: 'synthetic', site: 'M30',
  columns: { id: 'Order', asset: 'Asset', work: 'Description', crew: 'Crew', priority: 'P', stage: 'WO St', blocker: null, opened: 'Order Date', due: 'Planned Complete', hours: null },
  dates: 'CYYDDD',
  statuses: [{ code: 'MA', meaning: 'Approved', stage: 'Ready' }, { code: 'MB', meaning: 'Waiting on parts', stage: 'Blocked' }, { code: '99', meaning: 'Closed', stage: 'Closed' }],
  priorities: [{ code: '1', meaning: 'Urgent' }, { code: '', meaning: 'Not set' }],
  only: [{ column: 'Branch', values: ['M30'] }, { column: 'Ty', values: ['WM'] }],
  crewOptional: true,
}
const JDE = [
  'Order,Ty,Branch,Asset,Description,Crew,P,WO St,Order Date,Planned Complete',
  '1,WM,         M30,P-1,Replace seal,MECH,1,MA,126335,126355', // due 2026-12-21
  '2,WM,M30,P-2,Rebuild pump,MECH,1,MB,126335,127001', // due 2027-01-01
  '3,WM,M30,P-3,Check valve,,,MA,126335,0',
  '4,WM,M30,P-4,Old job,MECH,1,99,126001,126002',
  '5,WM,M31,P-5,Other site,MECH,1,ZZ,126335,126355',
  '6,WO,M30,P-6,Other type,MECH,7,MA,126335,126355', '',
].join('\n')
const confirmed = (rules = M30) => ({ ...rules, version: 'confirmed-1', synthetic: false })
const loadM30 = (csv = JDE, rules = M30) => loadBacklog(request({ site: 'M30', rules: 'confirmed-1' }), exportPair({ csv }), [confirmed(rules)])

test('confirmed rules read a real-looking export: site, order types, JDE dates and codes', () => {
  const loaded = loadM30()
  assert.ok(loaded.ok, loaded.reasons?.join(' '))
  const { open, closed, excluded } = loaded.backlog
  assert.deepEqual(open.map((o) => [o.id, o.stage, o.due, o.late, o.blocker, o.crew]), [
    ['1', 'Ready', '2026-12-21', 7, '', 'MECH'], ['2', 'Blocked', '2027-01-01', -4, 'Waiting on parts', 'MECH'], ['3', 'Ready', '', null, '', 'No crew'],
  ])
  assert.deepEqual([closed, excluded], [['4'], 2])
  const report = writeBacklog(loaded.backlog)
  assert.match(report, /2 records of other sites or order types/)
  assert.doesNotMatch(report, /Made-up/)
  assert.equal(checkBacklog(loaded.backlog, report).pass, true)
})

test('confirmed rules count only for their own pull, environment and site', () => {
  for (const over of [{ site: 'M31' }, { environment: 'production' }, { pull: 'OTHER' }]) assert.equal(mappingFor({ ...REQUEST, site: 'M30', ...over }, [confirmed()]), null)
  // Nothing confirmed can replace the demo's rules.
  assert.equal(mappingFor(REQUEST, [{ ...confirmed(), site: REQUEST.site }]).version, 'demo-1')
})

test('each way of writing a date is read, and a date that is none is held', () => {
  const dated = (dates, text) => loadM30(JDE.replace('126335,126355', `${text},${text}`).replace('126335,127001', `${text},${text}`).replace('126335,0', `${text},`).replace('126001,126002', `${text},`), { ...M30, dates })
  for (const [dates, text] of [['YYYY-MM-DD', '2026-12-05'], ['YYYY-MM-DD', '2026-12-05T00:00:00.000-0800'], ['YYYYMMDD', '20261205'], ['MM/DD/YYYY', '12/5/2026'], ['DD/MM/YYYY', '05/12/2026'], ['CYYDDD', '126339']]) {
    const loaded = dated(dates, text)
    assert.ok(loaded.ok, `${dates}: ${loaded.reasons?.join(' ')}`)
    assert.equal(loaded.backlog.open[0].due, '2026-12-05', dates)
  }
  for (const [dates, text] of [['CYYDDD', '126366'], ['CYYDDD', '126000'], ['MM/DD/YYYY', '13/05/2026'], ['YYYYMMDD', '20260230'], ['YYYYMMDD', '126339'], ['CYYDDD', '20261205']]) assert.equal(dated(dates, text).ok, false, `${dates} ${text}`)
})

test('a draft that does not fit the export is refused, with every unknown code at once', () => {
  const refused = (rules, pattern, csv = JDE) => {
    const trial = tryRules({ ...M30, ...rules }, exportPair({ csv }))
    assert.equal(trial.ok, false)
    assert.match(trial.reasons.join(' '), pattern)
  }
  refused({ statuses: M30.statuses.slice(0, 1) }, /not in the rules: MB \(1\), 99 \(1\)/)
  refused({ priorities: M30.priorities.slice(0, 1) }, /not in the rules: \(blank\) \(1\)/)
  refused({ columns: { ...M30.columns, due: 'Due' } }, /column "Due" is missing/)
  refused({ only: [{ column: 'Branch', values: ['M99'] }] }, /no orders/)
  refused({ only: [] }, /ZZ \(1\)/)
  refused({ crewOptional: false }, /WO 3 .* has no crew/)
  refused({ dates: 'MM/DD/YYYY' }, /no valid opening date/)
})

test('the user sees what each rule does, also on an export whose count was not checked', () => {
  const trial = tryRules(M30, exportPair({ csv: JDE, status: STATUS.unchecked }))
  assert.ok(trial.ok, trial.reasons?.join(' '))
  for (const line of ['MA = Approved (2)', 'MB = Waiting on parts (1)', 'Planning: no code', 'Left out: M31 (1)', 'That gives 4 orders: 3 open, 1 closed.', '1 overdue, 1 without a date', 'WO 1: Replace seal. Ready, priority 1, crew MECH.', 'Opened 2026-12-01, due 2026-12-21, no hours given.']) assert.ok(trial.text.includes(line), `${line}\n${trial.text}`)
})
