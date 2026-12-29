import { useCallback, useEffect, useRef, useState } from 'react'
import type { DashboardData } from '@/lib/dashboard'
import type { BotView } from '@/lib/types'
import { api } from './api'

type State = { data: DashboardData | null; error: string | null }

// One read for the sidebar count and the page. Follows the employee list, and the
// clock, which still ticks when the server is gone.
export function useDashboard(bots: BotView[], now: number): State & { refresh: () => Promise<void> } {
  const [state, setState] = useState<State>({ data: null, error: null })
  // Reads are numbered as they start, so a slow old one can't replace a newer answer.
  const reads = useRef({ started: 0, loaded: 0, failed: 0 })

  const refresh = useCallback(async () => {
    const r = reads.current
    const n = ++r.started
    try {
      const data = await api.dashboard()
      if (n < r.loaded) return
      r.loaded = n
      setState((cur) => ({ data, error: n > r.failed ? null : cur.error }))
    } catch (e) {
      if (n < r.loaded || n < r.failed) return
      r.failed = n
      setState((cur) => ({ ...cur, error: (e as Error).message }))
    }
  }, [])

  useEffect(() => void refresh(), [bots, now, refresh])

  useEffect(() => {
    const onReturn = () => {
      if (document.visibilityState === 'visible') void refresh()
    }
    window.addEventListener('focus', onReturn)
    document.addEventListener('visibilitychange', onReturn)
    return () => {
      window.removeEventListener('focus', onReturn)
      document.removeEventListener('visibilitychange', onReturn)
    }
  }, [refresh])

  return { ...state, refresh }
}
