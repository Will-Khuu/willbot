'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { chatMarkdown } from '@/lib/chatlog'
import { assignText, dropDrafts } from '@/lib/drafts'
import { isRetired } from '@/lib/employee'
import { applyOrder } from '@/lib/roster'
import type { Answers, BotView, Capabilities, ChatItem, Effort, MemoryEntry, Model, StreamEvent } from '@/lib/types'
import type { Usage } from '@/lib/usage'
import { api, localError } from './api'
import { Roster } from './Roster'
import { ChatPane } from './ChatPane'
import { Details, type PanelTarget } from './Details'
import { Plugins } from './Plugins'
import { Marketplace } from './Marketplace'
import { Handbook } from './Handbook'
import { Phone } from './Phone'
import { Dashboard } from './Dashboard'
import { updateDrafts } from './drafts'
import { useDashboard } from './useDashboard'
import { useUnread } from './seen'
import { limitNotice } from './UsageMeter'

// Below this width the right panel overlays the chat instead of taking a column.
const WIDE = '(min-width: 1200px)'

function isWide(): boolean {
  return window.matchMedia(WIDE).matches
}

function upsert(items: ChatItem[], item: ChatItem): ChatItem[] {
  const i = items.findIndex((x) => x.id === item.id)
  if (i < 0) return [...items, item]
  const next = items.slice()
  next[i] = item
  return next
}

export function App() {
  const [bots, setBots] = useState<BotView[]>([])
  const [selectedId, setSelectedId] = useState('chief')
  const [items, setItems] = useState<ChatItem[] | null>(null)
  const [memory, setMemory] = useState<MemoryEntry[]>([])
  const [billingVar, setBillingVar] = useState<string | null>(null)
  const [panelOpen, setPanelOpen] = useState(false)
  const [panelFocus, setPanelFocus] = useState<{ target: PanelTarget; n: number }>({ target: 'top', n: 0 })
  const [settingsView, setSettingsView] = useState<'plugins' | 'phone' | 'handbook' | 'marketplace' | 'dashboard' | null>(null)
  const pluginsOpen = settingsView === 'plugins'
  const phoneOpen = settingsView === 'phone'
  const handbookOpen = settingsView === 'handbook'
  const marketplaceOpen = settingsView === 'marketplace'
  const dashboardOpen = settingsView === 'dashboard'
  // The chat on screen was opened from the dashboard, so it offers a way back.
  const [fromDashboard, setFromDashboard] = useState(false)
  // Bumped to move focus when what had it is gone from the screen.
  const [focusMove, setFocusMove] = useState<{ to: 'chat' | 'dashboard'; n: number }>({ to: 'chat', n: 0 })
  const [caps, setCaps] = useState<Capabilities | null>(null)
  const [user, setUser] = useState<string | null>(null)
  const [usage, setUsage] = useState<Usage | null>(null)
  const [now, setNow] = useState(() => Date.now())
  // Bumped when an employee changes routines, so the panel reloads them.
  const [routinesRev, setRoutinesRev] = useState(0)
  const selectedRef = useRef(selectedId)
  selectedRef.current = selectedId
  // Item id -> the change number of its last live update (stream or a click here).
  const changes = useRef({ n: 0, at: new Map<string, number>() })
  // Which of the employee's chats is on screen, and a count of the switches between them.
  const shown = useRef<{ id: string | undefined; switches: number }>({ id: undefined, switches: 0 })
  const touch = (id: string) => changes.current.at.set(id, ++changes.current.n)

  const bot = bots.find((b) => b.id === selectedId) ?? null
  // bots also holds the retired ones, for their names and records.
  const team = bots.filter((b) => !isRetired(b))
  const retired = bots.filter(isRetired)
  const busy = team.some((b) => b.status !== 'idle')
  const limit = limitNotice(usage, now)
  const isUnread = useUnread(bots, settingsView ? null : selectedId)
  const activity = `${items?.length ?? 0}:${items?.at(-1)?.id ?? ''}:${bot?.status ?? ''}`

  const refreshBots = useCallback(async () => {
    try {
      setBots(await api.bots())
    } catch {}
  }, [])

  const dashboard = useDashboard(bots, now)

  const refreshUsage = useCallback(async () => {
    try {
      setUsage(await api.usage())
    } catch {}
    setNow(Date.now())
  }, [])

  const refreshChat = useCallback(async (id: string) => {
    const since = changes.current.n
    const { switches } = shown.current
    try {
      const chat = await api.chat(id)
      if (selectedRef.current !== id || shown.current.switches !== switches) return
      // A switch made while this window was offline shows only in the id.
      const sameChat = shown.current.id === chat.id
      shown.current.id = chat.id
      // A copy that changed live after the read began is newer than the file's.
      const newer = (itemId: string) => (changes.current.at.get(itemId) ?? -1) > since
      setItems((cur) => {
        const live = new Map((cur ?? []).map((x) => [x.id, x]))
        const merged = chat.items.map((x) => (newer(x.id) ? (live.get(x.id) ?? x) : x))
        const fetched = new Set(chat.items.map((x) => x.id))
        return [...merged, ...(cur ?? []).filter((x) => !fetched.has(x.id) && (sameChat || newer(x.id)))]
      })
    } catch {}
  }, [])

  const refreshMemory = useCallback(async (id: string) => {
    try {
      const entries = await api.memory(id)
      if (selectedRef.current === id) setMemory(entries)
    } catch {}
  }, [])

  useEffect(() => {
    void refreshBots()
    api.health().then(
      (h) => {
        setBillingVar(h.apiKeySet ? h.billingVar : null)
        setUser(h.user)
      },
      () => {},
    )
    api.capabilities().then(setCaps, (e: Error) => setCaps({ error: e.message }))
    setPanelOpen(isWide())
  }, [refreshBots])

  useEffect(() => {
    const t = setInterval(refreshBots, busy ? 2000 : 10000)
    return () => clearInterval(t)
  }, [busy, refreshBots])

  // Usage only arrives with real model calls, so poll faster while someone works.
  useEffect(() => {
    void refreshUsage()
    const t = setInterval(refreshUsage, busy ? 15_000 : 60_000)
    return () => clearInterval(t)
  }, [busy, refreshUsage])

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(t)
  }, [])

  const loadChat = useCallback((id: string) => {
    setItems(null)
    changes.current.at.clear()
    shown.current = { id: undefined, switches: shown.current.switches + 1 }
    void refreshChat(id)
  }, [refreshChat])

  useEffect(() => {
    setMemory([])
    loadChat(selectedId)
    void refreshMemory(selectedId)
  }, [selectedId, loadChat, refreshMemory])

  // One stream per selected employee carries everything its session does,
  // whoever started the turn. A reconnect reloads the chat file to catch up.
  useEffect(() => {
    const id = selectedId
    const source = new EventSource(`/api/chats/${id}/stream`)
    source.onopen = () => void refreshChat(id)
    source.onmessage = (msg: MessageEvent<string>) => {
      if (selectedRef.current !== id) return
      const e = JSON.parse(msg.data) as StreamEvent
      if (e.type === 'status') {
        void refreshBots()
        void refreshMemory(id)
        void refreshUsage()
        return
      }
      if (e.type === 'items') {
        void refreshBots()
        return
      }
      if (e.type === 'chat') {
        loadChat(id)
        return
      }
      if (e.type === 'routines') {
        setRoutinesRev((n) => n + 1)
        void refreshBots()
        return
      }
      changes.current.at.set(e.item.id, ++changes.current.n)
      setItems((cur) => upsert(cur ?? [], e.item))
      if (e.item.kind === 'approval' || e.item.kind === 'question') void refreshBots()
    }
    return () => source.close()
  }, [selectedId, loadChat, refreshBots, refreshChat, refreshMemory, refreshUsage])

  useEffect(() => {
    if (focusMove.n === 0) return
    if (focusMove.to === 'dashboard') return document.getElementById('dashboard-button')?.focus()
    const composer = document.getElementById('composer')
    composer?.focus()
    // An employee who is paused or busy has a composer that can't take focus.
    if (document.activeElement !== composer) document.getElementById('back-to-dashboard')?.focus()
  }, [focusMove])

  const selectBot = (id: string) => {
    setSelectedId(id)
    setSettingsView(null)
    setFromDashboard(false)
  }

  const openFromDashboard = (id: string) => {
    if (!bots.some((b) => b.id === id)) return
    selectBot(id)
    setFromDashboard(true)
    setFocusMove((f) => ({ to: 'chat', n: f.n + 1 }))
    if (!isWide()) setPanelOpen(false)
  }

  const send = async (text: string, attachments: string[], model: NonNullable<Model> | null, effort: Effort | null) => {
    const id = selectedId
    try {
      await api.send(id, text, attachments, model, effort)
    } catch (e) {
      if (selectedRef.current === id) setItems((cur) => [...(cur ?? []), localError((e as Error).message)])
    }
    void refreshBots()
  }

  const run = (fn: () => Promise<unknown>) => async () => {
    try {
      await fn()
    } catch (e) {
      setItems((cur) => [...(cur ?? []), localError((e as Error).message)])
    }
    await refreshBots()
  }

  const decide = async (approvalId: string, decision: 'allow' | 'deny') => {
    touch(approvalId)
    setItems((cur) =>
      (cur ?? []).map((x) =>
        x.id === approvalId && x.kind === 'approval' ? { ...x, state: decision === 'allow' ? 'allowed' : 'denied' } : x,
      ),
    )
    await run(() => api.decide(approvalId, decision))()
    await refreshChat(selectedId)
  }

  const answer = async (questionId: string, answers: Answers) => {
    touch(questionId)
    setItems((cur) =>
      (cur ?? []).map((x) => (x.id === questionId && x.kind === 'question' ? { ...x, answers, state: 'answered' } : x)),
    )
    await run(() => api.answer(questionId, answers))()
    await refreshChat(selectedId)
  }

  const patch = (body: { folder?: string; extraFolders?: string[]; model?: Model; browser?: boolean; hidden?: boolean; router?: boolean; managerId?: string | null; driveLink?: string }) => async () => {
    await api.patchBot(selectedId, body)
    await refreshBots()
  }

  const openPanel = (target: PanelTarget) => {
    setPanelOpen(true)
    setPanelFocus((f) => ({ target, n: f.n + 1 }))
  }

  const nameOf = (id: string) => bots.find((b) => b.id === id)?.name ?? id

  const saveMemory = async (entries: MemoryEntry[]) => {
    setMemory(entries)
    try {
      setMemory(await api.saveMemory(selectedId, entries))
    } catch (e) {
      setItems((cur) => [...(cur ?? []), localError((e as Error).message)])
      void refreshMemory(selectedId)
    }
  }

  return (
    <div className="shell">
      {billingVar && (
        <div className="keyBanner" role="alert">
          {billingVar === 'ANTHROPIC_API_KEY' ? 'API key set' : `${billingVar} is set`}: usage will be billed to the API,
          not your plan. Remove {billingVar} from your shell or Claude Code settings, then restart the server, to use your
          Claude plan. Bots will not run until then.
        </div>
      )}
      <div className={`columns${panelOpen && bot && !settingsView ? ' withPanel' : ''}`}>
        <Roster
          bots={team}
          retired={retired}
          selectedId={selectedId}
          pluginsOpen={pluginsOpen}
          phoneOpen={phoneOpen}
          handbookOpen={handbookOpen}
          usage={usage}
          now={now}
          user={user}
          isUnread={isUnread}
          onSelect={(id) => {
            selectBot(id)
            if (!isWide()) setPanelOpen(false)
          }}
          onItemChanged={() => void refreshBots()}
          dashboardOpen={dashboardOpen}
          decisions={dashboard.data?.decisions.length ?? null}
          onDashboard={() => setSettingsView('dashboard')}
          account={caps && !('error' in caps) ? caps.account : undefined}
          onReorder={(order) => {
            setBots((cur) => applyOrder(cur, order))
            void run(() => api.orderBots(order))()
          }}
          onPin={(id, pinned) => void run(() => api.patchBot(id, { pinned }))()}
          marketplaceOpen={marketplaceOpen}
          onMarketplace={() => setSettingsView('marketplace')}
          onPlugins={() => setSettingsView('plugins')}
          onPhone={() => setSettingsView('phone')}
          onHandbook={() => setSettingsView('handbook')}
        />
        {dashboardOpen ? (
          <Dashboard
            data={dashboard.data}
            error={dashboard.error}
            bots={bots}
            now={now}
            onRefresh={async () => {
              await Promise.all([refreshBots(), dashboard.refresh()])
            }}
            onOpenChat={openFromDashboard}
            onAssign={(id, text) => {
              if (text) updateDrafts((cur) => assignText(cur, id, text))
              openFromDashboard(id)
            }}
            onMarketplace={() => setSettingsView('marketplace')}
          />
        ) : marketplaceOpen ? (
          <Marketplace
            caps={caps}
            teamSize={team.length}
            onHired={async (id) => {
              await refreshBots()
              selectBot(id)
            }}
            onOpen={selectBot}
            onBack={() => setSettingsView(null)}
          />
        ) : phoneOpen ? (
          <Phone onBack={() => setSettingsView(null)} />
        ) : handbookOpen ? (
          <Handbook nameOf={nameOf} onBack={() => setSettingsView(null)} />
        ) : pluginsOpen ? (
          <Plugins caps={caps} nameOf={(id) => bots.find((b) => b.id === id)?.name ?? id} onBack={() => setSettingsView(null)} />
        ) : null}
        {/* Its own slot, so the chat keeps its place while the dashboard is over it. */}
        {settingsView && !dashboardOpen ? null : bot ? (
          <ChatPane
            behind={dashboardOpen}
            onDashboard={
              fromDashboard
                ? () => {
                    setSettingsView('dashboard')
                    setFocusMove((f) => ({ to: 'dashboard', n: f.n + 1 }))
                  }
                : null
            }
            bot={bot}
            bots={bots}
            items={items ?? []}
            loading={items === null}
            working={bot.status === 'working' || bot.status === 'needs_approval'}
            blocked={billingVar !== null}
            now={now}
            limit={limit}
            onSend={send}
            onStop={run(() => api.stop(bot.id))}
            onSwitchChat={(open) => run(() => api.switchChat(bot.id, open))()}
            onRestart={run(() => api.restart(bot.id))}
            onTakeOver={run(() => api.patchBot(bot.id, { paused: !bot.paused }))}
            onDecide={decide}
            onAnswer={answer}
            panelOpen={panelOpen}
            models={caps && !('error' in caps) ? caps.models : {}}
            onTogglePanel={() => (panelOpen ? setPanelOpen(false) : openPanel('top'))}
            onDetails={() => openPanel('job')}
          />
        ) : dashboardOpen ? null : (
          <main className="chat" aria-busy="true" />
        )}
        {/* Hidden, not gone, behind the dashboard: it can hold text that isn't saved yet. */}
        {bot && (!settingsView || dashboardOpen) && (
          <Details
            bot={bot}
            memory={memory}
            caps={caps}
            open={panelOpen && !dashboardOpen}
            focus={panelFocus}
            activity={activity}
            routinesRev={routinesRev}
            now={now}
            shareText={() => chatMarkdown(bot.name, items ?? [], nameOf)}
            onClose={() => setPanelOpen(false)}
            onSaveJob={async (job) => {
              await api.patchBot(bot.id, { job })
              await refreshBots()
            }}
            onSaveMemory={saveMemory}
            onSaveFolder={(folder) => patch({ folder })()}
            onSaveDriveLink={(driveLink) => patch({ driveLink })()}
            onSaveExtraFolders={(extraFolders) => patch({ extraFolders })()}
            onSaveModel={(model) => run(patch({ model }))()}
            onSaveBrowser={(browser) => run(patch({ browser }))()}
            onSaveHidden={(hidden) => run(patch({ hidden }))()}
            team={team}
            onSaveManager={(managerId) => run(patch({ managerId }))()}
            onSaveRouter={(router) => run(patch({ router }))()}
            onLeft={async (how) => {
              if (how === 'deleted') {
                updateDrafts((cur) => dropDrafts(cur, bot.id))
                setSelectedId('chief')
                setFromDashboard(false)
              }
              await refreshBots()
            }}
          />
        )}
      </div>
    </div>
  )
}
