'use client'

import { useEffect, useState } from 'react'
import { CATEGORIES, connectorState, type CatalogCard } from '@/lib/catalog'
import { MODEL_LABELS } from '@/lib/router'
import { scheduleWords } from '@/lib/routines'
import { MAX_BOTS, type Capabilities } from '@/lib/types'
import { api } from './api'
import { Avatar } from './Avatar'
import { Icon } from './icons'

const ACCOUNT_TEXT = { connected: 'Connected', 'sign-in': 'Needs sign-in', missing: 'Not set up' } as const

type Props = {
  caps: Capabilities | null
  teamSize: number
  onHired: (botId: string) => Promise<void>
  onOpen: (botId: string) => void
  onBack: () => void
}

export function Marketplace({ caps, teamSize, onHired, onOpen, onBack }: Props) {
  const [cards, setCards] = useState<CatalogCard[] | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [hiring, setHiring] = useState(false)

  useEffect(() => {
    api.marketplace().then(setCards, (e: Error) => setError(e.message))
  }, [])

  const hire = async (id: string) => {
    setHiring(true)
    setError(null)
    try {
      await onHired((await api.hire(id)).id)
    } catch (e) {
      setError((e as Error).message)
      setHiring(false)
    }
  }

  const q = query.trim().toLowerCase()
  const all = cards ?? []
  const shown = all.filter((c) =>
    (category === null || c.category === category) && [c.name, c.summary, c.job].some((s) => s.toLowerCase().includes(q)))
  const categories = CATEGORIES.filter((name) => all.some((c) => c.category === name))
  const card = all.find((c) => c.id === openId) ?? null
  const back = () => {
    if (!card) return onBack()
    setOpenId(null)
    setError(null)
  }

  return (
    <main className="chat pluginsView" aria-labelledby="marketplace-title">
      <header className="paneHead">
        <button className="iconButton" aria-label={card ? 'Back to the marketplace' : 'Back to chat'} data-tip="Back" onClick={back}>
          <Icon name="chevronLeft" />
        </button>
        <h2 className="chatName" id="marketplace-title">{card ? card.name : 'Hire an employee'}</h2>
      </header>
      <div className="pluginsScroll">
        <div className={`pluginsInner${card ? '' : ' marketInner'}`}>
          {error && <p className="formError" role="alert">{error}</p>}
          {cards === null && !error && <p className="mutedText" aria-live="polite">Loading employees…</p>}
          {card ? (
            <CardPage card={card} caps={caps} full={teamSize >= MAX_BOTS} hiring={hiring} onHire={() => void hire(card.id)} onOpen={onOpen} />
          ) : cards && (
            <>
              <div className="marketTools">
                <div className="searchBox marketSearch">
                  <Icon name="search" size={16} />
                  <label htmlFor="market-search" className="visuallyHidden">Search the marketplace</label>
                  <input id="market-search" type="search" placeholder="Search" value={query} onChange={(e) => setQuery(e.target.value)} autoComplete="off" />
                </div>
                {categories.length > 1 && (
                  <div className="marketFilter" role="group" aria-label="Category">
                    {[null, ...categories].map((name) => (
                      <button key={name ?? 'all'} className="marketChip" aria-pressed={category === name} onClick={() => setCategory(name)}>
                        {name ?? 'All'}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <ul className="marketGrid">
                {shown.map((c) => (
                  <li key={c.id}>
                    <button className="marketCard" onClick={() => setOpenId(c.id)}>
                      <Avatar id={c.id} name={c.name} src={c.avatar} size={48} />
                      <span className="marketName">{c.name}</span>
                      <span className="marketSummary">{c.summary}</span>
                      <span className="marketMeta">
                        {c.category}
                        {c.hiredId && <span className="statusPill ok">Hired</span>}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              {shown.length === 0 && <p className="mutedText">No employee matches. Try another search or category.</p>}
            </>
          )}
        </div>
      </div>
    </main>
  )
}

type CardPageProps = {
  card: CatalogCard
  caps: Capabilities | null
  full: boolean
  hiring: boolean
  onHire: () => void
  onOpen: (botId: string) => void
}

function CardPage({ card, caps, full, hiring, onHire, onOpen }: CardPageProps) {
  const connectors = caps && !('error' in caps) ? caps.connectors : null
  const { browser, model, router } = card.settings
  const { hiredId } = card
  return (
    <>
      <div className="marketHero">
        <Avatar id={card.id} name={card.name} src={card.avatar} size={64} />
        <div>
          <p className="marketName">{card.summary}</p>
          <p className="mutedText">{card.category}</p>
        </div>
        {hiredId ? (
          <button className="secondaryButton" onClick={() => onOpen(hiredId)}>Open chat</button>
        ) : (
          <button className="primaryButton" disabled={full || hiring} onClick={onHire}>{hiring ? 'Hiring…' : 'Hire'}</button>
        )}
      </div>
      {full && !hiredId && <p className="pluginsNote">Your team is full ({MAX_BOTS} employees). Remove someone first.</p>}

      <section className="pluginGroup" aria-labelledby="market-job">
        <h3 className="sectionLabel" id="market-job">Job</h3>
        <p className="detailText">{card.job}</p>
      </section>

      <section className="pluginGroup" aria-labelledby="market-accounts">
        <h3 className="sectionLabel" id="market-accounts">Accounts</h3>
        {card.connectors.length === 0 ? <p className="mutedText">Needs no connected accounts.</p> : (
          <ul className="pluginList">
            {card.connectors.map((c) => {
              const state = connectors && connectorState(connectors, c.name)
              return (
                <li key={c.name} className="pluginRow">
                  <span className="marketRowText"><strong>{c.name}</strong>{c.required ? '' : ' (optional)'}<br />{c.why}</span>
                  <span className={`statusPill ${state === 'connected' ? 'ok' : ''}`}>{state ? ACCOUNT_TEXT[state] : 'Checking…'}</span>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      <section className="pluginGroup" aria-labelledby="market-routines">
        <h3 className="sectionLabel" id="market-routines">Routines</h3>
        {card.routines.length === 0 ? <p className="mutedText">Works when you message it.</p> : (
          <>
            <p className="mutedText">Off until you turn them on in the details panel.</p>
            <ul className="pluginList">
              {card.routines.map((r) => (
                <li key={r.name} className="pluginRow">
                  <span className="marketRowText">
                    <strong>{r.name}</strong><br />{scheduleWords(r.schedule)}
                    {r.precheck && <><br />Checks first with <code>{r.precheck.command}</code></>}
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <section className="pluginGroup" aria-labelledby="market-settings">
        <h3 className="sectionLabel" id="market-settings">Settings</h3>
        <p className="detailText">
          {browser ? 'Can use a browser.' : 'No browser.'}{' '}
          {router ? 'Picks a model for each task.' : model ? `Always uses ${MODEL_LABELS[model]}.` : 'Uses your default model.'}
        </p>
        <p className="mutedText">
          {card.driveLock
            ? 'Works only from one Google Drive folder, which you pick after hiring. It can\'t run commands, open files on this computer or use your other accounts.'
            : 'Like every employee, it can run commands and change files on this computer. You can change these settings after hiring.'}
        </p>
      </section>
    </>
  )
}
