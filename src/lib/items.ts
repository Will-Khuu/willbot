import { z } from 'zod'

const DAY_MS = 86_400_000
// Starts the chat label of an automatic follow-up on tracked items.
export const FOLLOW_UP = 'Follow-up: '
export const ITEM_STATUSES = ['needs_you', 'waiting', 'doing', 'done', 'dropped'] as const
export const ItemSchema = z.object({
  id: z.string(), botId: z.string(),
  title: z.string().trim().min(1).max(120),
  detail: z.string().trim().max(1000).nullable(),
  status: z.enum(ITEM_STATUSES),
  due: z.iso.date().nullable(),
  link: z.url().nullable(),
  checkBackAt: z.iso.datetime().nullable(),
  nudgedFor: z.iso.date().nullable(),
  waitingSince: z.iso.datetime().nullable().default(null),
  phoneNotice: z.enum(['pending', 'sent']).nullable().default(null),
  phoneNoticeAt: z.iso.datetime().nullable().default(null),
  createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(),
})
export type Item = z.infer<typeof ItemSchema>
export const ItemsFileSchema = z.array(ItemSchema)
export const ItemInputSchema = ItemSchema.pick({ title: true, detail: true, status: true, due: true, link: true })
  .extend({
    status: z.enum(['needs_you', 'waiting', 'doing']),
    detail: ItemSchema.shape.detail.optional(),
    due: ItemSchema.shape.due.optional(),
    link: ItemSchema.shape.link.optional(),
  })
export const ItemPatchSchema = ItemSchema.pick({ title: true, detail: true, status: true, due: true, link: true }).partial()
export type ItemInput = z.infer<typeof ItemInputSchema>
export type ItemPatch = z.infer<typeof ItemPatchSchema>

export function checkBackAfter(now: Date): string {
  return new Date(now.getTime() + 3 * DAY_MS).toISOString()
}

export function newItem(botId: string, input: ItemInput, now: Date): Item {
  return ItemSchema.parse({
    ...input, id: crypto.randomUUID(), botId,
    detail: input.detail ?? null, due: input.due ?? null, link: input.link ?? null,
    checkBackAt: input.status === 'waiting' ? checkBackAfter(now) : null,
    waitingSince: input.status === 'waiting' ? now.toISOString() : null,
    phoneNotice: input.status === 'needs_you' ? 'pending' : null,
    phoneNoticeAt: input.status === 'needs_you' ? now.toISOString() : null,
    nudgedFor: null, createdAt: now.toISOString(), updatedAt: now.toISOString(),
  })
}

export function patchItem(item: Item, patch: ItemPatch, now: Date): Item {
  const next = { ...item, ...patch, updatedAt: now.toISOString() }
  if (next.status !== 'waiting') next.checkBackAt = null
  else if (item.status !== 'waiting') next.checkBackAt = checkBackAfter(now)
  if (next.status !== 'waiting') next.waitingSince = null
  else next.waitingSince = item.status === 'waiting' ? item.waitingSince ?? item.updatedAt : now.toISOString()
  const enteringNeedsYou = next.status === 'needs_you' && item.status !== 'needs_you'
  if (enteringNeedsYou && item.phoneNotice !== 'sent') {
    next.phoneNotice = 'pending'
    next.phoneNoticeAt = now.toISOString()
  } else if (next.status !== 'needs_you' && item.phoneNotice === 'pending') {
    next.phoneNotice = null
    next.phoneNoticeAt = null
  }
  if (next.due !== item.due) next.nudgedFor = null
  return next
}

export function isOpen(item: Item): boolean {
  return ['needs_you', 'waiting', 'doing'].includes(item.status)
}

export function isOverdue(item: Item, today: string): boolean {
  return isOpen(item) && item.due !== null && item.due < today
}

export function inboxOrder(items: Item[], today: string): Item[] {
  return [...items].sort((a, b) => Number(isOverdue(b, today)) - Number(isOverdue(a, today))
    || (a.due ?? '9999-99-99').localeCompare(b.due ?? '9999-99-99')
    || b.createdAt.localeCompare(a.createdAt))
}

export function checkBacksDue(items: Item[], now: Date): Item[] {
  return items.filter((i) => i.status === 'waiting' && i.checkBackAt !== null && Date.parse(i.checkBackAt) <= +now)
}

export function overdueNudgesDue(items: Item[], today: string): Item[] {
  return items.filter((i) => i.status === 'doing' && isOverdue(i, today) && i.nudgedFor !== i.due)
}

export function prune(items: Item[], now: Date): Item[] {
  return items.filter((i) => isOpen(i) || Date.parse(i.updatedAt) >= +now - 30 * DAY_MS)
}

export function assertItemCaps(items: Item[]): void {
  const open = items.filter(isOpen)
  if (open.length > 300) throw new Error('At most 300 open items are allowed in total. Close an item first.')
  const counts = new Map<string, number>()
  for (const item of open) {
    const count = (counts.get(item.botId) ?? 0) + 1
    if (count > 60) throw new Error('At most 60 open items are allowed per employee. Close an item first.')
    counts.set(item.botId, count)
  }
}

// Goes with the user's reply or decision, because employees forget to close
// what it settles. Null when nothing is waiting on the user.
export function settleNote(items: readonly Item[], botId: string): string | null {
  const open = items.filter((i) => i.botId === botId && i.status === 'needs_you')
  if (open.length === 0) return null
  const list = open.map((i) => `${JSON.stringify(i.title)} (id ${i.id})`).join(', ')
  return `[will-bot still shows the user these as needing them: ${list}. Before you reply, call update_item for each one that this answers or approves: done, or doing if you still have work to do on it. Leave the rest, and don't mention this note.]`
}

export function localToday(now: Date): string {
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}

export function waitingDate(item: Item): string {
  return localToday(new Date(item.waitingSince ?? item.updatedAt))
}

export function dueLabel(item: Item, now: Date): string | null {
  if (!item.due) return null
  if (isOverdue(item, localToday(now))) return 'Overdue'
  const end = new Date(now)
  end.setDate(end.getDate() + 6)
  const soon = item.due <= localToday(end)
  const date = new Date(`${item.due}T12:00:00`)
  const format: Intl.DateTimeFormatOptions = soon ? { weekday: 'short' } : { month: 'short', day: 'numeric' }
  return `Due ${date.toLocaleDateString('en-US', format)}`
}
