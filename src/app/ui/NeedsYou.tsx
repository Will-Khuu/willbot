'use client'

import { useEffect, useState } from 'react'
import { z } from 'zod'
import { dueLabel, waitingDate, inboxOrder, isOverdue, ItemSchema, localToday, type Item } from '@/lib/items'
import type { BotView } from '@/lib/types'
import { Avatar } from './Avatar'
import { Icon } from './icons'

const ListedItemsSchema = z.array(ItemSchema.extend({ employee: z.string() }))
const CardsSchema = z.array(z.object({
  id: z.string(), botId: z.string(), ownerId: z.string(), action: z.string(),
}))

const TasksSchema = z.array(z.object({ runId: z.string(), botId: z.string(), title: z.string(), employee: z.string() }))

type ListedItem = Item & { employee: string }
type Card = { id: string; botId: string; ownerId: string; action: string }
type Task = z.infer<typeof TasksSchema>[number]
type Props = { bots: BotView[]; now: number; onSelect: (id: string) => void; onChanged: () => void }

export function NeedsYou({ bots, now, onSelect, onChanged }: Props) {
  const [items, setItems] = useState<ListedItem[]>([])
  const [tasks, setTasks] = useState<Task[]>([])
  const [cards, setCards] = useState<Card[]>([])
  const [expanded, setExpanded] = useState(false)
  const [revision, setRevision] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState<string[]>([])

  useEffect(() => {
    const controller = new AbortController()
    const refresh = async () => {
      try {
        const responses = await Promise.all([
          fetch('/api/items', { signal: controller.signal }),
          fetch('/api/approvals', { signal: controller.signal }),
        ])
        if (responses.some((response) => !response.ok)) throw new Error('Could not refresh Needs you.')
        const [tracked, decisions] = await Promise.all(responses.map((response) => response.json()))
        if (controller.signal.aborted) return
        setItems(ListedItemsSchema.parse(tracked.items))
        setTasks(TasksSchema.parse(tracked.tasks))
        setCards(CardsSchema.parse(decisions))
        setError(null)
      } catch (cause) {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause))
      }
    }
    void refresh()
    return () => controller.abort()
  }, [bots, now, revision])

  const change = async (item: Item, status: 'done' | 'dropped') => {
    setSaving((ids) => [...ids, item.id])
    try {
      const response = await fetch(`/api/items/${encodeURIComponent(item.id)}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status }),
      })
      if (!response.ok) throw new Error((await response.json()).error ?? 'Could not update item.')
      const updated = await response.json()
      setItems((current) => current.map((i) => i.id === item.id ? { ...i, ...updated } : i))
      setRevision((n) => n + 1)
      onChanged()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setSaving((ids) => ids.filter((id) => id !== item.id))
    }
  }

  const today = localToday(new Date(now))
  const needs = inboxOrder(items.filter((i) => i.status === 'needs_you'), today) as ListedItem[]
  const waiting = items.filter((i) => i.status === 'waiting')
  const count = tasks.length + needs.length
  const empty = cards.length === 0 && tasks.length === 0 && needs.length === 0 && waiting.length === 0
  if (empty && !error) return null

  const row = (item: ListedItem, waits = false) => {
    const overdue = isOverdue(item, today)
    const due = dueLabel(item, new Date(now))
    const owner = bots.find((b) => b.id === item.botId)
    const safeLink = item.link && /^https?:\/\//i.test(item.link) ? item.link : null
    return (
      <li className="needsRow" key={item.id}>
        <button className="needsOpen" title={item.title} onClick={() => onSelect(item.botId)}>
          <Avatar id={owner?.template ?? item.botId} name={item.employee} src={owner?.avatar} size={26} />
          <span>
            <span className="needsTitle">{item.title}</span>
            <span className={overdue && !waits ? 'needsDue overdue' : 'needsDue'}>
              {waits ? `${item.employee} · since ${waitingDate(item)}`
                : due ?? item.employee}
            </span>
          </span>
        </button>
        {safeLink && <a href={safeLink} target="_blank" rel="noreferrer" aria-label={`Open link for ${item.title}`}>
          <Icon name="share" size={14} />
        </a>}
        <div className="needsActions">
          <button disabled={saving.includes(item.id)} onClick={() => void change(item, 'done')}>Done</button>
          <button disabled={saving.includes(item.id)} onClick={() => void change(item, 'dropped')}>Dismiss</button>
        </div>
      </li>
    )
  }

  return (
    <section className={count ? 'needsYou' : 'needsYou wideOnly'} aria-label="Needs you">
      <h2 className="sectionLabel">Needs you</h2>
      {error && <p className="formError" role="alert">{error}</p>}
      <ul>
        {cards.map((card) => <li key={card.id}>
          <button className="needsCard" onClick={() => onSelect(card.ownerId)}>
            {bots.find((bot) => bot.id === card.botId)?.name ?? card.botId} · {card.action}
          </button>
        </li>)}
        {(expanded ? tasks : tasks.slice(0, 8)).map((task) => {
          const owner = bots.find((b) => b.id === task.botId)
          return (
            <li className="needsRow" key={task.runId}>
              <button className="needsOpen" title={task.title} onClick={() => onSelect(task.botId)}>
                <Avatar id={owner?.template ?? task.botId} name={task.employee} src={owner?.avatar} size={26} />
                <span>
                  <span className="needsTitle">{task.title}</span>
                  <span className="needsDue">{task.employee}</span>
                </span>
              </button>
            </li>
          )
        })}
        {(expanded ? needs : needs.slice(0, Math.max(0, 8 - tasks.length))).map((item) => row(item))}
      </ul>
      {!expanded && count > 8 && <button onClick={() => setExpanded(true)}>+ {count - 8} more</button>}
      {waiting.length > 0 && <details>
        <summary>Waiting on others ({waiting.length})</summary>
        <ul>{waiting.map((item) => row(item, true))}</ul>
      </details>}
    </section>
  )
}
