import { z } from 'zod'
import { BotNameSchema } from './names'
import { RoutineInputSchema } from './routines'
import { ModelSchema, type Connector } from './types'

export const CATEGORIES = ['Job search', 'Research', 'Writing', 'Marketing', 'Operations', 'Engineering'] as const

// The folder name, which is also the hired employee's `template`. Permanent.
export const ENTRY_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/

// marketplace/<id>/employee.json. Strict, so a misspelled field fails the checks.
export const EntrySchema = z.strictObject({
  name: BotNameSchema,
  category: z.enum(CATEGORIES),
  summary: z.string().trim().min(1).max(120),
  job: z.string().trim().min(1).max(500),
  // What it can be given, for whoever hands out work.
  responsibilities: z.array(z.string().trim().min(1).max(200)).max(12).default([]),
  // What it must never do, or always do, in every chat and task.
  constraints: z.array(z.string().trim().min(1).max(200)).max(12).default([]),
  // The employee's first chat message. Fixed text, so hiring makes no model call.
  welcome: z.string().trim().min(1).max(1000),
  settings: z.strictObject({
    browser: z.boolean(),
    model: ModelSchema.default(null),
    router: z.boolean().default(true),
  }),
  // Accounts, by the name Claude shows for the connector ("Gmail").
  connectors: z.array(z.strictObject({ name: z.string().min(1), why: z.string().min(1), required: z.boolean() })),
  routines: z.array(RoutineInputSchema),
  // Works only from one Google Drive folder, which the user picks after hiring.
  driveLock: z.boolean().default(false),
  // Needs the web, commands or a login window, which a tracked task has not, so other
  // employees message it. A report that will-bot calculates still runs as a task.
  worksInChat: z.boolean().default(false),
  // Saves finished work through a connected account, which a tracked task can't
  // reach, so other employees message it instead of assigning it a task.
  savesToAccount: z.boolean().default(false),
  // Another entry whose working folder this employee reads.
  readsFolderOf: z.string().optional(),
  // False hides it from the gallery; people who hired it keep it.
  listed: z.boolean().default(true),
})
export type Entry = z.infer<typeof EntrySchema>
export type CatalogEntry = Entry & { id: string; dir: string; hasAvatar: boolean }
// What the gallery gets. hiredId is the employee already hired from this entry.
export type CatalogCard = Entry & { id: string; avatar: string | null; hiredId: string | null }

export type ConnectorState = 'connected' | 'sign-in' | 'missing'

export function connectorState(connectors: readonly Pick<Connector, 'name' | 'status'>[], name: string): ConnectorState {
  const found = connectors.find((c) => c.name.toLowerCase() === name.toLowerCase())
  if (!found) return 'missing'
  return found.status === 'connected' ? 'connected' : 'sign-in'
}
