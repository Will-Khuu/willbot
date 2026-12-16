import { z } from 'zod'
import { tool } from '@anthropic-ai/claude-agent-sdk'
import { TRACK_ITEM, UPDATE_ITEM, LIST_ITEMS } from './guard'
import { ItemInputSchema, ItemPatchSchema, ITEM_STATUSES } from './items'
import { sendItemNotice } from './telegram'
import { createItem, listItems, updateItem } from './store'
import type { Bot } from './types'

function text(value: unknown, isError = false) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value) }], ...(isError ? { isError } : {}) }
}

export function itemTools(bot: Bot) {
  return [
    tool('track_item', 'Track open work for yourself.', ItemInputSchema.shape, async (input) => {
      try {
        const item = createItem(bot.id, ItemInputSchema.parse(input))
        if (item.status === 'needs_you') {
          void sendItemNotice(item).catch((error) => console.error('will-bot: item phone notice failed', error))
        }
        return text({ id: item.id })
      } catch (error) {
        return text(error instanceof Error ? error.message : String(error), true)
      }
    }),
    tool('update_item', 'Keep one of your tracked items current.', {
      id: z.string(), ...ItemPatchSchema.shape,
    }, async ({ id, ...patch }) => {
      const owned = listItems().find((i) => i.id === id && i.botId === bot.id)
      if (!owned) return text('No such item of your own.', true)
      try {
        const item = updateItem(id, ItemPatchSchema.parse(patch), bot.id)!
        const newlyNeedsYou = item.status === 'needs_you' && owned.status !== 'needs_you'
        if (newlyNeedsYou) {
          void sendItemNotice(item).catch((error) => console.error('will-bot: item phone notice failed', error))
        }
        return text(item)
      } catch (error) {
        return text(error instanceof Error ? error.message : String(error), true)
      }
    }),
    tool('list_items', 'List tracked items. The Chief may list every employee’s items.', {
      status: z.enum(ITEM_STATUSES).optional(), employee: z.string().optional(),
    }, async ({ status, employee }) => {
      if (employee && employee !== bot.id && bot.builtin !== 'chief') {
        return text('You can see only your own items.', true)
      }
      const visible = listItems().filter((i) => bot.builtin === 'chief' || i.botId === bot.id)
      return text(visible.filter((i) => (!employee || i.botId === employee) && (!status || i.status === status)))
    }),
  ]
}

export const ITEM_ACTIVITY: Record<string, (input: Record<string, unknown>) => string> = {
  [TRACK_ITEM]: (i) => `Tracked '${i.title}' · ${String(i.status).replace('_', ' ')}`,
  [UPDATE_ITEM]: (i) => {
    const title = listItems().find((item) => item.id === i.id)?.title ?? 'an item'
    return i.status ? `Marked '${title}' ${String(i.status).replace('_', ' ')}` : `Changed '${title}'`
  },
  [LIST_ITEMS]: () => 'Checked tracked items',
}
