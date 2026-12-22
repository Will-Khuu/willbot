'use client'

import { useEffect, useState } from 'react'
import type { TelegramAction, TelegramSettings } from '@/lib/telegramCore'
import { api } from './api'
import { Icon } from './icons'

export function Phone({ onBack }: { onBack: () => void }) {
  const [settings, setSettings] = useState<(TelegramSettings & { unreadable: boolean }) | null>(null)
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [loadError, setLoadError] = useState('')

  useEffect(() => {
    let active = true
    const refresh = async () => {
      try {
        const next = await api.telegram()
        if (active) { setSettings(next); setLoadError('') }
      } catch { if (active) setLoadError('Could not load Telegram settings.') }
    }
    void refresh()
    const timer = setInterval(() => void refresh(), 5000)
    return () => { active = false; clearInterval(timer) }
  }, [])

  const update = async (action: TelegramAction) => {
    setBusy(true)
    setError('')
    try {
      setSettings(await api.configureTelegram(action))
      if (action.action === 'token' || action.action === 'forget') setToken('')
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not update Telegram settings.') }
    finally { setBusy(false) }
  }

  const expired = settings?.pairing && Date.parse(settings.pairing.expiresAt) <= Date.now()
  const detailDisabled = busy || settings?.unreadable
  return (
    <main className="chat pluginsView" aria-labelledby="phone-title">
      <header className="paneHead">
        <button className="iconButton" aria-label="Back to chat" data-tip="Back" onClick={onBack}><Icon name="chevronLeft" /></button>
        <h2 className="chatName" id="phone-title">Phone (Telegram)</h2>
      </header>
      <div className="pluginsScroll"><div className="pluginsInner phoneSettings">
        <p className="pluginsNote">Answer employee approvals and questions from your phone when you're away from this computer. Employees can also text you when you ask them to, for example "text me when you're done". will-bot connects to Telegram without opening a port on your Mac.</p>
        {(error || loadError) && <p className="formError" role="alert">{error || loadError}</p>}
        {settings?.unreadable && <p className="formError" role="alert">
          Telegram settings were unreadable. Press Forget to reset.
        </p>}
        {!settings && !error && !loadError && <p className="mutedText" aria-live="polite">Loading Telegram settings…</p>}
        {settings && <>
          <section className="pluginGroup" aria-labelledby="phone-token">
            <h3 className="sectionLabel" id="phone-token">1. Create your bot</h3>
            <p>In Telegram, open <a href="https://t.me/BotFather" target="_blank" rel="noreferrer">@BotFather</a> and send <code>/newbot</code>. Follow its steps, then paste the bot token here.</p>
            <p className="mutedText">Use a separate bot for each copy of will-bot.</p>
            <form onSubmit={(event) => { event.preventDefault(); void update({ action: 'token', token }) }} className="phoneTokenForm">
              <label className="fieldLabel" htmlFor="telegram-token">Bot token {settings.tokenSet && <span className="mutedText">· Saved</span>}</label>
              <input className="field" id="telegram-token" type="password" autoComplete="off" spellCheck={false} value={token} placeholder={settings.tokenSet ? 'Paste a new token to replace it' : 'Paste your bot token'} onChange={(e) => setToken(e.target.value)} disabled={busy} required />
              <button className="primaryButton alignStart" type="submit" disabled={busy || !token.trim()}>Save token</button>
            </form>
          </section>
          <section className="pluginGroup" aria-labelledby="phone-pair">
            <h3 className="sectionLabel" id="phone-pair">2. Pair your phone</h3>
            {settings.paired ? <p role="status">Paired. Approval and question cards will come to your bot's private chat.</p> : <>
              <p>Get a pairing code, open your bot in Telegram, and send the message below in a private chat.</p>
              {settings.pairing && !expired && <div className="phonePairing" role="status"><code>pair {settings.pairing.code}</code><p className="mutedText">Expires {new Date(settings.pairing.expiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.</p></div>}
              {expired && <p className="mutedText">Your code expired. Get a new one.</p>}
              {settings.locked && <p className="formError">Pairing is locked for an hour after too many wrong codes. Try again later.</p>}
              <button className="secondaryButton alignStart" disabled={busy || !settings.tokenSet || settings.locked} onClick={() => void update({ action: 'pair' })}>Get pairing code</button>
            </>}
            {settings.paired && <button className="secondaryButton alignStart" disabled={busy} onClick={() => void update({ action: 'unpair' })}>Unpair phone</button>}
          </section>
          <section className="pluginGroup" aria-labelledby="phone-when">
            <h3 className="sectionLabel" id="phone-when">When cards go to your phone</h3>
            <p className="mutedText">
              Off: a card goes to your phone only once you've been away from this computer for 3 minutes (no mouse or keyboard).
              {' '}A card already waiting when you leave goes then.
            </p>
            <label className="toggle">
              <span>Send right away, even when I'm at the computer</span>
              <input type="checkbox" role="switch" checked={settings.cards === 'always'} disabled={detailDisabled}
                onChange={(e) => void update({ action: 'cards', mode: e.target.checked ? 'always' : 'away' })} />
            </label>
          </section>
          <section className="pluginGroup" aria-labelledby="phone-privacy">
            <h3 className="sectionLabel" id="phone-privacy">Card privacy</h3>
            <p className="mutedText">
              Card text goes through Telegram's servers. Off: approvals send only the one-line action.
              {' '}Questions, and messages you ask employees to send, are always sent in full.
            </p>
            <label className="toggle">
              <span>Include approval details and body</span>
              <input type="checkbox" role="switch" checked={settings.detail} disabled={detailDisabled}
                onChange={(e) => void update({ action: 'detail', on: e.target.checked })} />
            </label>
          </section>
          {(settings.tokenSet || settings.unreadable) && <button className="secondaryButton alignStart" disabled={busy} onClick={() => void update({ action: 'forget' })}>Forget bot token and pairing</button>}
        </>}
      </div></div>
    </main>
  )
}
