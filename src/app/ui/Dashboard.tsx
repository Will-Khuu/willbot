'use client'

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { DashboardData } from '@/lib/dashboard'
import { decisionCountWords, greeting, todayWords } from '@/lib/dashboardWords'
import type { BotView } from '@/lib/types'
import { DashboardDrawer, type DrawerTarget } from './DashboardDrawer'
import { AssignMenu, type OpenDrawer } from './dashboardParts'
import { Activity, chattingBots, Needs, Ready, Recent, Waiting } from './dashboardSections'
import { Icon } from './icons'

export type DashboardProps = {
  // Null until the first successful read. Kept when a later read fails.
  data: DashboardData | null
  // Why the last read failed.
  error: string | null
  bots: BotView[]
  now: number
  onRefresh: () => Promise<void>
  // Opens the employee's chat, with a way back to the dashboard.
  onOpenChat: (botId: string) => void
  // Opens the employee's composer, with text to edit if any. Nothing is sent.
  onAssign: (botId: string, text?: string) => void
  onMarketplace: () => void
}

export function Dashboard({ data, error, bots, now, onRefresh, onOpenChat, onAssign, onMarketplace }: DashboardProps) {
  const [selected, setSelected] = useState<DrawerTarget | null>(null)
  const needsHeading = useRef<HTMLHeadingElement>(null)
  const opener = useRef<HTMLElement | null>(null)
  const at = new Date(now)

  // Follows the open decision while it is in the queue. Once it is gone, the last copy stays.
  const live = selected?.kind === 'decision' ? data?.decisions.find((d) => d.key === selected.decision.key) : undefined
  if (live && selected?.kind === 'decision' && live !== selected.decision) setSelected({ kind: 'decision', decision: live })

  const open: OpenDrawer = (target, from) => {
    opener.current = from
    // A task that waits for the user is that decision, wherever it was opened from.
    const decision = target.kind === 'task' && data?.decisions.find((d) => d.key === `run:${target.runId}`)
    setSelected(decision ? { kind: 'decision', decision } : target)
  }

  const closed = selected === null
  // The opener can go as the drawer closes, or with a refresh soon after.
  useEffect(() => {
    if (!closed || !opener.current || document.activeElement !== document.body) return
    if (opener.current.isConnected) return opener.current.focus()
    opener.current = null
    needsHeading.current?.focus()
  }, [closed])
  useEffect(() => {
    if (!closed || !opener.current || opener.current.isConnected) return
    opener.current = null
    if (document.activeElement === document.body) needsHeading.current?.focus()
  }, [closed, data])

  const untouched = data !== null && !error
    && data.decisions.length + data.commitments.length + data.deliverables.length + data.work.length === 0
  const quiet = data !== null && data.routines.length + chattingBots(data.work, bots).length === 0

  const scroller = useRef<HTMLDivElement>(null)
  const wide = useWide(scroller)

  const sections = () => {
    if (!data) return null
    const activity = !(untouched && quiet) && <Activity data={data} bots={bots} now={at} onOpen={open} onOpenChat={onOpenChat} />
    const recent = data.decisions.length === 0 && data.recent.length > 0 && <Recent recent={data.recent} bots={bots} now={at} onOpen={open} />
    const needs = untouched ? (
      <div className="dashCard dashStart">
        <h2 ref={needsHeading} tabIndex={-1}>Nothing is in progress yet</h2>
        <p className="dashDetail">Give an employee a first task, or hire someone for the job. What needs you and what is finished will show up here.</p>
        <div className="dashStartActions">
          <AssignMenu bots={bots} onAssign={onAssign} />
          <button type="button" className="secondaryButton dashButton" onClick={onMarketplace}>Hire an employee</button>
        </div>
      </div>
    ) : <Needs data={data} stale={error !== null} headingRef={needsHeading} bots={bots} now={at} onOpen={open} onAssign={onAssign} />
    const waiting = !untouched && <Waiting commitments={data.commitments} bots={bots} now={at} onAssign={onAssign} onOpenChat={onOpenChat} onRefresh={onRefresh} />
    const ready = !untouched && <Ready deliverables={data.deliverables} bots={bots} now={at} onOpen={open} onRefresh={onRefresh} />
    return wide
      ? <><div>{needs}{ready}{recent}</div><div>{waiting}{activity}</div></>
      : <>{needs}{waiting}{ready}{activity}{recent}</>
  }

  return (
    <>
      <main className="chat dashboard" aria-label="Dashboard">
        <header className="paneHead">
          <Icon name="dashboard" size={18} />
          <span className="chatName">Dashboard</span>
        </header>
        <div className="dashScroll" ref={scroller} aria-busy={data === null && !error}>
          <div className="dashInner">
            <div className="dashHello">
              <div>
                <h1>{greeting(at)}</h1>
                <p className="mutedText">{todayWords(at)}</p>
              </div>
              <AssignMenu bots={bots} onAssign={onAssign} />
            </div>
            <p className="visuallyHidden" role="status">{data && !error ? decisionCountWords(data.decisions.length) : ''}</p>

            {data === null ? (error ? <Failed error={error} onRefresh={onRefresh} /> : <Loading />) : (
              <>
                {error && (
                  <div className="dashBanner" role="alert">
                    <p>Couldn’t refresh. This may be out of date.</p>
                    <TryAgain onRefresh={onRefresh} />
                  </div>
                )}
                <div className={wide ? 'dashSections wide' : 'dashSections'}>{sections()}</div>
              </>
            )}
          </div>
        </div>
      </main>
      {selected && (
        <DashboardDrawer
          target={selected}
          gone={selected.kind === 'decision' && live === undefined}
          bots={bots}
          now={now}
          onClose={() => setSelected(null)}
          onChanged={onRefresh}
          onOpenChat={onOpenChat}
        />
      )}
    </>
  )
}

// Room for two columns. The sections change places in the page itself, so reading
// and Tab order follow what is on screen in both layouts.
const WIDE_PX = 780
function useWide(ref: RefObject<HTMLElement | null>): boolean {
  const [wide, setWide] = useState(false)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => setWide(el.clientWidth >= WIDE_PX)
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    return () => watch.disconnect()
  }, [ref])
  return wide
}

function Loading() {
  return (
    <div className="dashLoading">
      <p className="mutedText" role="status">Loading your dashboard…</p>
      {[0, 1, 2].map((i) => <span key={i} aria-hidden="true" />)}
    </div>
  )
}

function Failed({ error, onRefresh }: { error: string; onRefresh: () => Promise<void> }) {
  return (
    <div className="dashCard dashFailed" role="alert">
      <h2>Couldn’t load the dashboard</h2>
      <p className="dashDetail">{error}</p>
      <TryAgain onRefresh={onRefresh} />
    </div>
  )
}

function TryAgain({ onRefresh }: { onRefresh: () => Promise<void> }) {
  const [trying, setTrying] = useState(false)
  const retry = async () => {
    setTrying(true)
    try {
      await onRefresh()
    } catch {
      // The page shows why through `error`.
    } finally {
      setTrying(false)
    }
  }
  return <button type="button" className="secondaryButton dashButton" disabled={trying} onClick={() => void retry()}>{trying ? 'Trying…' : 'Try again'}</button>
}
