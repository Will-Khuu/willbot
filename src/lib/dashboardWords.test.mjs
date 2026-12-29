import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadLib } from './testing.mjs'

process.env.TZ = 'America/New_York'

const words = await loadLib('dashboardWords.ts')

// A Thursday.
const now = new Date(2026, 8, 24, 8, 15)
const at = (day, hour = 9, minute = 0) => new Date(2026, 8, day, hour, minute).toISOString()
// Newer Node versions put a narrow space before AM and PM.
const spaced = (text) => text.replace(/\u202f/g, ' ')

test('the header has the local date and a greeting for the local hour', () => {
  assert.equal(words.todayWords(now), 'Thursday, September 24')
  const greet = (hour) => words.greeting(new Date(2026, 8, 24, hour))
  assert.deepEqual([0, 11, 12, 17, 18, 23].map(greet), [
    'Good morning', 'Good morning', 'Good afternoon', 'Good afternoon', 'Good evening', 'Good evening',
  ])
})

test('a due date reads as overdue, today, a weekday or a date, and as nothing when none is set', () => {
  assert.deepEqual([null, '2026-09-23', '2026-09-24', '2026-09-25', '2026-10-05'].map((due) => words.dueWords(due, now)), [
    null, 'Overdue', 'Due today', 'Due Fri', 'Due Oct 5',
  ])
})

test('a follow-up is overdue only when someone set its date', () => {
  const say = (followUp, dated, isDue) => words.followUpWords({ followUp, dated, isDue }, now)
  assert.equal(say(null, false, false), null)
  assert.equal(say('2026-09-22', true, true), 'Follow-up overdue')
  assert.equal(say('2026-09-24', true, true), 'Follow up today')
  assert.equal(say('2026-09-30', true, false), 'Due Wed')
  assert.equal(say('2026-09-22', false, true), 'Follow up today')
  assert.equal(say('2026-09-24', false, false), 'Checks back today')
  assert.equal(say('2026-09-30', false, false), 'Checks back Wed')
})

test('time waiting counts calendar days, also across a clock change', () => {
  assert.equal(words.waitingWords(at(24, 7), now), 'Waiting since today')
  assert.equal(words.waitingWords(at(23, 23, 50), now), 'Waiting 1 day')
  assert.equal(words.waitingWords(at(19), now), 'Waiting 5 days')
  assert.equal(words.waitingWords(new Date(2026, 9, 31, 12).toISOString(), new Date(2026, 10, 2, 1)), 'Waiting 2 days')
})

const commitment = {
  id: 'item-1', botId: 'bot-1', title: 'Dates for the site visit', detail: 'The plant manager has the calendar.',
  link: 'https://example.invalid/visit', since: at(19), followUp: '2026-09-24', dated: true, isDue: true,
}

test('a reminder request holds the recorded facts and says not to send', () => {
  const text = words.reminderText(commitment, now)
  assert.match(text, /Do not send it or contact anyone/)
  for (const fact of [
    'Waiting for: Dates for the site visit', 'Details: The plant manager has the calendar.',
    'Waiting since: September 19, 2026 (5 days)', 'Follow-up date: September 24, 2026', 'Link: https://example.invalid/visit',
  ]) assert.ok(text.split('\n').includes(fact), fact)
  assert.doesNotMatch(text, /item-1|bot-1/)
})

test('a reminder request leaves out what is not recorded', () => {
  const text = words.reminderText({ ...commitment, detail: null, link: null, dated: false, since: at(24, 7) }, now)
  assert.doesNotMatch(text, /Details:|Link:|Follow-up date:|null|days/)
  assert.match(text, /Waiting since: September 24, 2026\n/)
})

test('the report headline fits none, one, some and all', () => {
  const say = (overdue, ready) => words.reportHeadline({ overdue, ready })
  assert.equal(say(5, 2), 'Of 5 overdue jobs, 2 are ready to schedule')
  assert.equal(say(5, 1), 'Of 5 overdue jobs, 1 is ready to schedule')
  assert.equal(say(5, 0), 'None of the 5 overdue jobs are ready to schedule')
  assert.equal(say(5, 5), 'All 5 overdue jobs are ready to schedule')
  assert.equal(say(1, 1), 'The 1 overdue job is ready to schedule')
  assert.equal(say(1, 0), 'The 1 overdue job is not ready to schedule')
  assert.equal(say(0, 0), 'No jobs are overdue')
})

test('the parts of the bar add up to the overdue jobs and leave out empty ones', () => {
  const parts = (p) => words.reportParts(p).map(({ count, label }) => `${count} ${label}`)
  assert.deepEqual(parts({ overdue: 5, ready: 2, blocked: 2, inProgress: 1 }), ['2 ready', '2 blocked', '1 in progress'])
  assert.deepEqual(parts({ overdue: 4, ready: 0, blocked: 3, inProgress: 0 }), ['3 blocked', '1 other'])
  assert.deepEqual(parts({ overdue: 0, ready: 0, blocked: 0, inProgress: 0 }), [])
})

test('hours of ready jobs never hide unknown ones', () => {
  const say = (ready, readyHours, hoursUnknown) => words.readyHoursWords({ ready, readyHours, hoursUnknown })
  assert.equal(say(2, 9, 0), '9 hours of work in the ready jobs.')
  assert.equal(say(1, 1, 0), '1 hour of work in the ready job.')
  assert.equal(say(3, 9, 1), '9 hours of work known. 1 ready job has no hours recorded.')
  assert.equal(say(4, 7.5, 2), '7.5 hours of work known. 2 ready jobs have no hours recorded.')
  assert.equal(say(2, null, 2), 'The hours for the ready jobs are unknown.')
  assert.equal(say(0, null, 0), null)
})

test('the pull time keeps the clock of the export', () => {
  assert.equal(words.pulledWords('2026-09-24 06:00 (local time)', now), 'Data from 6 AM today')
  assert.equal(words.pulledWords('2026-09-20 18:05 (local time)', now), 'Data from Sep 20, 6:05 PM')
  assert.equal(words.pulledWords('2025-12-28 06:00 (local time)', now), 'Data from Dec 28, 2025, 6 AM')
  assert.equal(words.pulledWords('some time ago', now), 'Data from some time ago')
})

test('a past time names its day unless it is today', () => {
  assert.equal(spaced(words.pastWords(at(24, 7, 25), now)), '7:25 AM')
  assert.equal(spaced(words.pastWords(at(23, 16, 5), now)), 'Yesterday 4:05 PM')
  assert.equal(spaced(words.pastWords(at(20, 7, 25), now)), 'Sep 20, 7:25 AM')
})

test('the announced count is a sentence', () => {
  assert.deepEqual([0, 1, 3].map(words.decisionCountWords), [
    'Nothing needs you now.', '1 decision needs you.', '3 decisions need you.',
  ])
})
