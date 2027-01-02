import { z } from 'zod'
import { applyModel, changeDriveFolder, changeFolder, closeSession, markChiefStale, markStale } from '@/lib/agent'
import { parseFolderLink } from '@/lib/driveLock'
import { ExtraFoldersSchema, FolderPathSchema } from '@/lib/folders'
import { isRetired, managerProblem } from '@/lib/employee'
import { error, findBot, parseBody, type IdParams } from '@/lib/http'
import { BotNameSchema } from '@/lib/names'
import { retire } from '@/lib/retire'
import { listBots, updateBot } from '@/lib/store'
import { ModelSchema } from '@/lib/types'

const PatchBot = z
  .object({
    name: BotNameSchema.optional(),
    job: z.string().trim().min(1).max(500).optional(),
    paused: z.boolean().optional(),
    folder: FolderPathSchema.optional(),
    extraFolders: ExtraFoldersSchema.optional(),
    model: ModelSchema.optional(),
    browser: z.boolean().optional(),
    router: z.boolean().optional(),
    pinned: z.boolean().optional(),
    hidden: z.boolean().optional(),
    managerId: z.string().nullable().optional(),
    // The link of the one Drive folder a locked employee works from.
    driveLink: z.string().max(500).optional(),
  })
  .strict()

export async function PATCH(req: Request, { params }: IdParams) {
  const bot = findBot((await params).id)
  if (bot instanceof Response) return bot
  if (isRetired(bot)) return error(409, `${bot.name} is retired. Restore it first.`)
  const parsed = await parseBody(req, PatchBot)
  if (parsed instanceof Response) return parsed
  const { driveLink, ...body } = parsed
  if (bot.drive && (body.browser || body.extraFolders?.length)) return error(400, `${bot.name} can only use its Drive folder.`)
  let drive = bot.drive
  if (driveLink !== undefined) {
    if (!bot.drive) return error(400, `${bot.name} has no Drive folder setting.`)
    const link = parseFolderLink(driveLink)
    if ('problem' in link) return error(400, link.problem)
    drive = { folder: link.id }
  }
  if (body.hidden && bot.builtin === 'chief') return error(400, "The Chief of Staff can't be hidden.")
  const problem = body.managerId === undefined ? null : managerProblem(listBots(), bot, body.managerId)
  if (problem) return error(400, problem)
  const updated = updateBot(bot.id, { ...body, drive })
  // Take over: the guard sees paused from here on, then the session closes.
  if (body.paused) await closeSession(bot.id)
  if (body.folder !== undefined && body.folder !== bot.folder) await changeFolder(bot.id)
  if (drive?.folder !== bot.drive?.folder) await changeDriveFolder(bot.id)
  if (body.model !== undefined) await applyModel(bot.id, body.model)
  // Router off: back to the configured model at once. Router on takes effect with the next message.
  else if (body.router === false && bot.router && updated) await applyModel(bot.id, updated.model)
  // Extra folders keep the session's project, so the conversation resumes.
  const reopen = [body.name, body.job, body.browser, body.extraFolders, body.managerId].some((v) => v !== undefined)
  if (reopen) markStale(bot.id)
  // These only move the roster row, so the Chief's session can stay open.
  const rowOnly = Object.keys(body).every((k) => k === 'pinned' || k === 'hidden')
  if (bot.builtin !== 'chief' && !rowOnly) markChiefStale()
  return Response.json(updated)
}

// Takes the employee off the team and keeps everything it did. Deleting for good is purge/route.ts.
export async function DELETE(_req: Request, { params }: IdParams) {
  const bot = findBot((await params).id)
  if (bot instanceof Response) return bot
  if (bot.builtin === 'chief') return error(400, "The Chief of Staff can't be retired.")
  await retire(bot.id)
  return new Response(null, { status: 204 })
}
