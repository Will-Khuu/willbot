import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyOrder, inSidebar, moveBeside, neighbour, rosterOrder } from './roster.ts'

const bots = [{ id: 'a', pinned: false }, { id: 'p', pinned: true }, { id: 'b', pinned: false }, { id: 'q', pinned: true }, { id: 'c', pinned: false }]

test('pinned employees come first, each group in its own order', () => {
  assert.deepEqual(rosterOrder(bots).map((b) => b.id), ['p', 'q', 'a', 'b', 'c'])
})

test('an employee drops before or after another, and saving that order shows it', () => {
  assert.deepEqual(moveBeside(bots, 'c', 'a', 'before'), ['p', 'q', 'c', 'a', 'b'])
  const order = moveBeside(bots, 'a', 'b', 'after')
  assert.deepEqual(rosterOrder(applyOrder(bots, order)).map((b) => b.id), ['p', 'q', 'b', 'a', 'c'])
})

test('a drop that changes nothing or crosses the pinned group is refused', () => {
  assert.equal(moveBeside(bots, 'a', 'b', 'before'), null)
  assert.equal(moveBeside(bots, 'a', 'a', 'after'), null)
  assert.equal(moveBeside(bots, 'a', 'p', 'before'), null)
  assert.equal(moveBeside(bots, 'gone', 'a', 'before'), null)
})

test('the keyboard stops at the ends of a group', () => {
  assert.equal(neighbour(bots, 'b', -1), 'a')
  assert.equal(neighbour(bots, 'a', -1), null)
  assert.equal(neighbour(bots, 'c', 1), null)
  assert.equal(neighbour(bots, 'gone', 1), null)
})

test('an order that misses an employee keeps it, at the end', () => {
  assert.deepEqual(applyOrder(bots, ['c', 'gone', 'a']).map((b) => b.id), ['c', 'a', 'p', 'b', 'q'])
})

test('a hidden employee shows with the team only when it has something for the user', () => {
  assert.equal(inSidebar({ hidden: true, needs: 0 }, false), false)
  assert.equal(inSidebar({ hidden: true, needs: 1 }, false), true)
  assert.equal(inSidebar({ hidden: true, needs: 0 }, true), true)
  assert.equal(inSidebar({ hidden: false, needs: 0 }, false), true)
})
