import { z } from 'zod'
import type { BotId, PluginInfo } from './types'

const Installed = z.object({
  plugins: z.record(z.string(), z.array(z.object({ scope: z.string(), projectPath: z.string().optional() }))),
})

// A plugin installed with project or local scope loads only in that folder, so
// the probe (run elsewhere) misses it. installed_plugins.json names the folder.
// userPlugins come from the probe and load everywhere.
export function withFolderPlugins(userPlugins: readonly string[], installedJson: string | null, bots: readonly { id: BotId; folder: string }[]): PluginInfo[] {
  const list: PluginInfo[] = userPlugins.map((name) => ({ name, onlyFor: [] }))
  const parsed = Installed.safeParse(installedJson === null ? null : safeJson(installedJson))
  if (!parsed.success) return list
  for (const [key, installs] of Object.entries(parsed.data.plugins)) {
    const name = key.split('@')[0]!
    if (userPlugins.includes(name)) continue
    const onlyFor = bots.filter((b) => installs.some((i) => i.scope !== 'user' && i.projectPath === b.folder)).map((b) => b.id)
    if (onlyFor.length) list.push({ name, onlyFor })
  }
  return list
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
