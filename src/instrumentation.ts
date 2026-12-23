export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { ensureScheduler } = await import('./lib/scheduler')
    const { startHr } = await import('./lib/hrMigration')
    startHr()
    ensureScheduler()
    const { ensureTelegram } = await import('./lib/telegram')
    ensureTelegram()
  }
}
