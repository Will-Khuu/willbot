export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { ensureScheduler } = await import('./lib/scheduler')
    ensureScheduler()
    const { ensureTelegram } = await import('./lib/telegram')
    ensureTelegram()
  }
}
