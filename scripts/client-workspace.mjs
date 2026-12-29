// Makes a new, empty data folder the workspace of one client. Run it once, before
// will-bot first starts on that folder. See docs/client-workspaces.md.
//   WILLBOT_DATA=/full/path node scripts/client-workspace.mjs "Client name" [export environment ...]
import path from 'node:path'
import { registerHooks } from 'node:module'

const [client, ...environments] = process.argv.slice(2)
if (!client?.trim() || !process.env.WILLBOT_DATA) {
  console.error('Usage: WILLBOT_DATA=/full/path node scripts/client-workspace.mjs "Client name" [export environment ...]')
  process.exit(1)
}
registerHooks({
  resolve: (specifier, context, next) => next(context.parentURL?.includes('/src/lib/') && specifier.startsWith('./') && !path.extname(specifier) ? `${specifier}.ts` : specifier, context),
})
try {
  const { createWorkspace } = await import('../src/lib/clientWorkspace.ts')
  const { id } = createWorkspace(client, environments, new Date())
  console.log(`${process.env.WILLBOT_DATA} is now the workspace of ${client} (${id}).`)
} catch (e) {
  console.error(e.message)
  process.exit(1)
}
