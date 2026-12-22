import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { powershell } from './windows'

const run = promisify(execFile)

// The installed will-bot window, as macOS names it.
const APP_NAME = 'will-bot'
const BODY_MAX = 180
// Built by scripts/notifier/build.sh. Its banners carry will-bot's name and icon and open will-bot when clicked.
const HELPER = path.join(process.cwd(), '.notifier', 'will-bot.app')

async function frontmostApp(): Promise<string | null> {
  try {
    const { stdout: asn } = await run('lsappinfo', ['front'])
    const { stdout } = await run('lsappinfo', ['info', '-only', 'name', asn.trim()])
    return /"([^"]*)"\s*$/.exec(stdout.trim())?.[1] ?? null
  } catch {
    return null
  }
}

// A banner from the server, so it shows with no browser window open. Skipped
// while the will-bot window is in front: you are already looking.
export async function notify(title: string, body: string): Promise<void> {
  const text = body.length > BODY_MAX ? `${body.slice(0, BODY_MAX - 1)}…` : body
  try {
    if (process.platform === 'darwin') await notifyMac(title, text)
    if (process.platform === 'win32') await notifyWindows(title, text)
  } catch {}
}

// Without the helper it falls back to AppleScript, whose banners a click cannot route.
async function notifyMac(title: string, text: string): Promise<void> {
  if ((await frontmostApp()) === APP_NAME) return
  if (fs.existsSync(HELPER)) {
    await run('open', ['-g', '-n', '-a', HELPER, '--args', title, text])
    return
  }
  await run('osascript', [
    '-e', 'on run argv',
    '-e', 'display notification (item 2 of argv) with title (item 1 of argv)',
    '-e', 'end run',
    title,
    text,
  ])
}

// The registry entry is what lets a program without an installer package show
// banners under its own name. Clicking one opens will-bot in the browser.
export const WINDOWS_BANNER = `
$ErrorActionPreference = 'Stop'
Add-Type -Namespace WillBot -Name Front -MemberDefinition @'
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr window, System.Text.StringBuilder text, int max);
'@
$front = New-Object System.Text.StringBuilder 256
[void][WillBot.Front]::GetWindowText([WillBot.Front]::GetForegroundWindow(), $front, 256)
if ($front.ToString().StartsWith($env:WB_APP)) { exit }
$key = "HKCU:\\Software\\Classes\\AppUserModelId\\$env:WB_APP"
if (-not (Test-Path $key)) { [void](New-Item $key -Force) }
Set-ItemProperty $key DisplayName $env:WB_APP
Set-ItemProperty $key IconUri $env:WB_ICON
[void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
[void][Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]
$title, $body, $url = $env:WB_TITLE, $env:WB_BODY, $env:WB_URL | ForEach-Object { [Security.SecurityElement]::Escape($_) }
$xml = New-Object Windows.Data.Xml.Dom.XmlDocument
$xml.LoadXml("<toast activationType='protocol' launch='$url'><visual><binding template='ToastGeneric'><text>$title</text><text>$body</text></binding></visual></toast>")
$toast = New-Object Windows.UI.Notifications.ToastNotification $xml
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($env:WB_APP).Show($toast)
Write-Output 'shown'`

export function bannerValues(title: string, text: string): Record<string, string> {
  // XML allows no control characters, and one would lose the whole banner.
  const plain = (value: string) => value.replace(/\p{Cc}+/gu, ' ')
  return {
    WB_APP: APP_NAME,
    WB_TITLE: plain(title),
    WB_BODY: plain(text),
    WB_URL: `http://127.0.0.1:${process.env.PORT ?? 3000}`,
    WB_ICON: path.join(process.cwd(), 'public', 'icon-512.png'),
  }
}

async function notifyWindows(title: string, text: string): Promise<void> {
  await powershell(WINDOWS_BANNER, bannerValues(title, text))
}
