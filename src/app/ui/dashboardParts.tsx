'use client'

import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode, type Ref } from 'react'
import type { DrawerTarget } from './DashboardDrawer'
import { isRetired } from '@/lib/employee'
import type { BotView } from '@/lib/types'
import { Avatar } from './Avatar'
import { Icon, type IconName } from './icons'

// Same grid and stroke as icons.tsx, for shapes only the dashboard uses.
const EXTRA = {
  bubble: 'M6 5h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-6l-4 4v-4H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM8 9h8M8 12h5',
  chart: 'M4 4v16h16M9 16v-5M13 16V8M17 16v-3',
  warning: 'M12 4 2.8 20h18.4zM12 10v4.5M12 17.2h.01',
} as const

export type DashIconName = IconName | keyof typeof EXTRA

export function DashIcon({ name, size = 20 }: { name: DashIconName; size?: number }) {
  if (!(name in EXTRA)) return <Icon name={name as IconName} size={size} />
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={EXTRA[name as keyof typeof EXTRA]} />
    </svg>
  )
}

export type Tone = 'attention' | 'danger' | 'info' | 'success' | 'plain'

export function Mark({ icon, tone }: { icon: DashIconName; tone: Tone }) {
  return <span className={`dashMark ${tone}`}><DashIcon name={icon} /></span>
}

// The opener gets the focus back when the drawer closes.
export type OpenDrawer = (target: DrawerTarget, opener: HTMLElement) => void
export type OpenEvent = MouseEvent<HTMLButtonElement>

export const botOf = (bots: readonly BotView[], id: string) => bots.find((b) => b.id === id)
export const nameOf = (bots: readonly BotView[], id: string) => botOf(bots, id)?.name ?? 'A deleted employee'

export function Face({ bots, id }: { bots: readonly BotView[]; id: string }) {
  const bot = botOf(bots, id)
  return <Avatar id={bot?.template ?? id} name={nameOf(bots, id)} src={bot?.avatar} size={32} />
}

type SectionProps = {
  id: string
  title: string
  count?: number
  headingRef?: Ref<HTMLHeadingElement>
  action?: ReactNode
  children: ReactNode
}

export function Section({ id, title, count = 0, headingRef, action, children }: SectionProps) {
  return (
    <section className="dashSection" aria-labelledby={id}>
      <div className="dashSectionHead">
        <h2 id={id} ref={headingRef} tabIndex={headingRef ? -1 : undefined}>{title}</h2>
        {count > 0 && <span className="dashCount">{count}</span>}
        {action}
      </div>
      {children}
    </section>
  )
}

export function AssignMenu({ bots, onAssign }: { bots: BotView[]; onAssign: (botId: string) => void }) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const chief = bots.filter((b) => b.builtin === 'chief')
  const people = [...chief, ...bots.filter((b) => b.builtin !== 'chief' && !isRetired(b))]

  const items = () => [...(root.current?.querySelectorAll<HTMLElement>('[role=menuitem]') ?? [])]

  useEffect(() => {
    if (!open) return
    const away = (e: globalThis.MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', away)
    items()[0]?.focus()
    return () => document.removeEventListener('mousedown', away)
  }, [open])

  const onKeyDown = (e: KeyboardEvent) => {
    if (!open) return
    if (e.key === 'Tab') return setOpen(false)
    if (e.key === 'Escape') {
      e.preventDefault()
      setOpen(false)
      button.current?.focus()
      return
    }
    const all = items()
    const at = all.indexOf(document.activeElement as HTMLElement)
    const to = { ArrowDown: at + 1, ArrowUp: at < 0 ? all.length - 1 : at - 1 + all.length, Home: 0, End: all.length - 1 }[e.key]
    if (to === undefined) return
    e.preventDefault()
    all[to % all.length]?.focus()
  }

  return (
    <div className="dashAssign" ref={root} onKeyDown={onKeyDown}>
      <button
        ref={button}
        type="button"
        className="primaryButton dashButton"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={people.length === 0}
        onClick={() => setOpen(!open)}
      >
        <Icon name="plus" size={16} />
        Assign task
      </button>
      {open && (
        <div className="menu dashMenu" role="menu" aria-label="Assign a task to">
          {people.map((bot) => (
            <button
              key={bot.id}
              type="button"
              role="menuitem"
              tabIndex={-1}
              className="menuItem"
              onClick={() => {
                setOpen(false)
                onAssign(bot.id)
              }}
            >
              <Avatar id={bot.template ?? bot.id} name={bot.name} src={bot.avatar} size={26} />
              <span className="dashMenuName">{bot.name}</span>
              {bot.paused && <span className="menuHint">Paused</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
