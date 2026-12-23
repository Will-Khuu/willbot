import path from 'node:path'
import { registerHooks } from 'node:module'

const LIB = new URL('.', import.meta.url).href

// Imports a src/lib module whose own imports have no extension, as Next
// resolves them. cwd decides where that module's data and marketplace folders are.
export async function loadLib(name, cwd = process.cwd()) {
  const before = process.cwd()
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      const local = context.parentURL?.startsWith(LIB) && specifier.startsWith('./') && !path.extname(specifier)
      return nextResolve(local ? `${specifier}.ts` : specifier, context)
    },
  })
  process.chdir(cwd)
  try {
    return await import(new URL(name, LIB).href)
  } finally {
    process.chdir(before)
    hooks.deregister()
  }
}
