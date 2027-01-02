import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import { PAUSE_MS, QUIET_MS, speakable, speechChunks, speechProblem, startTalk, untilPause } from './talk.ts'

const reply = (id, text, botId = 'chief') => ({ kind: 'assistant', id, botId, text, at: '' })

function talkTo(t, { items = [], status = 'idle' } = {}) {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  t.after(() => mock.timers.reset())
  const seen = { state: null, sent: [], said: [], ear: null, done: null }
  const talk = startTalk({
    botId: 'chief', name: 'Chief', items, status,
    listen: (on) => {
      const ear = (seen.ear = on)
      return { stop: () => {}, abort: () => { if (seen.ear === ear) seen.ear = null } }
    },
    say: (text, done) => {
      assert.equal(seen.ear, null, 'the microphone is closed while speaking')
      seen.said.push(text)
      seen.done = done
      return () => { seen.done = null }
    },
    send: (text) => seen.sent.push(text),
    onState: (s) => { seen.state = s },
  })
  return { talk, seen }
}
const speak = (seen, text) => { seen.ear.onText(text); mock.timers.tick(PAUSE_MS) }

test('a spoken message is sent after a pause, the reply is read, and it listens again', (t) => {
  const old = reply('old', 'Earlier answer')
  const { talk, seen } = talkTo(t, { items: [old] })
  assert.equal(seen.state.phase, 'listening')
  seen.ear.onText('what is')
  mock.timers.tick(PAUSE_MS - 1)
  seen.ear.onText('what is next ')
  mock.timers.tick(PAUSE_MS - 1)
  assert.deepEqual(seen.sent, [])
  mock.timers.tick(1)
  assert.deepEqual(seen.sent, ['what is next'])
  // An old "idle" that arrives before the employee starts doesn't reopen the microphone.
  talk.update([old], 'idle')
  assert.equal(seen.state.phase, 'thinking')
  talk.update([old], 'working')
  talk.update([old, reply('a', 'Lunch')], 'idle')
  assert.deepEqual(seen.said, ['Lunch.'])
  seen.done()
  assert.equal(seen.state.phase, 'listening')
})

test('several replies are read in order, and it waits while the employee still works', (t) => {
  const { talk, seen } = talkTo(t)
  speak(seen, 'go')
  talk.update([reply('a', 'One.'), reply('t', 'From a teammate.', 'builder'), reply('b', 'Two.')], 'working')
  seen.done()
  seen.done()
  assert.deepEqual(seen.said, ['One.', 'Two.'])
  assert.equal(seen.state.phase, 'thinking')
  talk.update([], 'idle')
  assert.equal(seen.state.phase, 'listening')
})

test('a reply never interrupts the user', (t) => {
  const { talk, seen } = talkTo(t)
  seen.ear.onText('hold on')
  talk.update([reply('a', 'Late news.')], 'idle')
  assert.deepEqual(seen.said, [])
  mock.timers.tick(PAUSE_MS)
  assert.deepEqual(seen.sent, ['hold on'])
  assert.deepEqual(seen.said, ['Late news.'])
})

test('a decision is announced once and waits for the screen', (t) => {
  const { talk, seen } = talkTo(t)
  speak(seen, 'delete it')
  talk.update([], 'needs_approval')
  assert.deepEqual(seen.said, ['Chief needs your answer on the screen.'])
  seen.done()
  talk.update([], 'needs_approval')
  assert.equal(seen.said.length, 1)
  assert.equal(seen.state.phase, 'needsYou')
})

test('interrupting cuts off the reply and listens', (t) => {
  const { talk, seen } = talkTo(t)
  speak(seen, 'go')
  talk.update([reply('a', 'A long story.')], 'working')
  talk.interrupt()
  assert.equal(seen.done, null)
  assert.equal(seen.state.phase, 'listening')
})

test('silence reopens the microphone, then ends the conversation after a minute', (t) => {
  const { seen } = talkTo(t)
  seen.ear.onEnd('no-speech')
  mock.timers.tick(1000)
  assert.equal(seen.state.phase, 'listening')
  mock.timers.tick(QUIET_MS)
  seen.ear.onEnd('no-speech')
  assert.equal(seen.state.phase, 'ended')
  assert.match(seen.state.note, /quiet/)
})

test('a pause the browser cuts short neither sends the message nor loses it', (t) => {
  const { seen } = talkTo(t)
  seen.ear.onText('book a room')
  mock.timers.tick(PAUSE_MS - 1000)
  seen.ear.onEnd('no-speech')
  assert.deepEqual(seen.sent, [])
  seen.ear.onText('for Friday')
  assert.equal(seen.state.heard, 'book a room for Friday')
  mock.timers.tick(PAUSE_MS)
  assert.deepEqual(seen.sent, ['book a room for Friday'])
})

function dictate(t) {
  mock.timers.enable({ apis: ['setTimeout'] })
  t.after(() => mock.timers.reset())
  const seen = { ear: null, opened: 0, text: '', ended: [] }
  const listening = untilPause((on) => {
    seen.ear = on
    seen.opened++
    return { stop: () => on.onEnd(null), abort: () => { seen.ear = null } }
  })({ onText: (text) => { seen.text = text }, onEnd: (error) => seen.ended.push(error) })
  return { listening, seen }
}

test('the browser closing the microphone does not extend the pause', (t) => {
  const { seen } = dictate(t)
  seen.ear.onText('one')
  mock.timers.tick(PAUSE_MS - 1)
  seen.ear.onEnd(null)
  assert.equal(seen.opened, 2)
  assert.deepEqual(seen.ended, [])
  mock.timers.tick(1)
  assert.deepEqual(seen.ended, [null])
  assert.equal(seen.ear, null)
  assert.equal(seen.text, 'one')
})

test('stopping, a real error or hearing nothing at all ends listening at once', (t) => {
  const stopped = dictate(t)
  stopped.seen.ear.onText('one')
  stopped.listening.stop()
  assert.deepEqual([stopped.seen.opened, stopped.seen.ended], [1, [null]])
  mock.timers.tick(PAUSE_MS)
  assert.equal(stopped.seen.ended.length, 1)
  mock.timers.reset()

  const failed = dictate(t)
  failed.seen.ear.onText('one')
  failed.seen.ear.onEnd('network')
  assert.deepEqual([failed.seen.opened, failed.seen.ended], [1, ['network']])
  mock.timers.reset()

  const silent = dictate(t)
  silent.seen.ear.onEnd('no-speech')
  assert.deepEqual([silent.seen.opened, silent.seen.ended], [1, ['no-speech']])
})

test('a real speech error ends the conversation with the reason', (t) => {
  const { seen } = talkTo(t)
  seen.ear.onEnd('not-allowed')
  assert.deepEqual(seen.state, { phase: 'ended', note: speechProblem('not-allowed') })
})

test('ending stops everything, whatever arrives later', (t) => {
  const { talk, seen } = talkTo(t)
  seen.ear.onText('half a thou')
  talk.end()
  mock.timers.tick(PAUSE_MS)
  talk.update([reply('a', 'Hi.')], 'idle')
  assert.deepEqual([seen.sent, seen.said, seen.ear], [[], [], null])
  assert.equal(seen.state.phase, 'ended')
})

test('Markdown is read as plain sentences', () => {
  assert.equal(
    speakable('## Plan\n\n- **Call** [Sam](https://x.co/a)\n- See https://x.co/b\n\n```js\nlet a = 1\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nmy_file is `done`'),
    'Plan. Call Sam. See a link. The code is in the chat. The table is in the chat. my_file is done.',
  )
})

test('long speech is cut between sentences, and nothing is lost', () => {
  assert.deepEqual(speechChunks('One two. Three four. Five.', 20), ['One two. Three four.', 'Five.'])
  const long = 'word '.repeat(100).trim()
  const chunks = speechChunks(long, 50)
  assert.ok(chunks.every((c) => c.length <= 50))
  assert.equal(chunks.join(' '), long)
  assert.deepEqual(speechChunks(''), [])
  assert.deepEqual(speechChunks('First, the plan. Version 0.3.0 is out.', 22), ['First, the plan.', 'Version 0.3.0 is out.'])
  assert.deepEqual(speechChunks('When it is ready, send it to the team.', 25), ['When it is ready,', 'send it to the team.'])
  assert.deepEqual(speechChunks(long, Infinity), [long])
})

test('every speech error says something', () => {
  assert.match(speechProblem('network'), /Chrome/)
  assert.match(speechProblem('something-new'), /something-new/)
})
