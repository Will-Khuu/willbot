# Copied to the install folder, where it finds the current release and runs its
# scripts/windows.mjs. Plain ASCII, like install.ps1.
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$env:WILLBOT_HOME = $root
$scripts = "$root\releases\$((Get-Content "$root\current").Trim())\scripts"
$node = "$root\node\$((Get-Content -Raw "$scripts\windows-downloads.json" | ConvertFrom-Json).node.version)\node.exe"

if ($args[0] -eq 'start') {
  # Hidden from the start, so it and everything it starts never open a window.
  (Start-Process $node "`"$scripts\windows.mjs`" run" -WorkingDirectory $root -WindowStyle Hidden -PassThru).Id
  exit
}
& $node "$scripts\windows.mjs" @args
$code = $LASTEXITCODE
if ($args[0] -eq 'uninstall' -and $code -eq 0) {
  # Here, because a running node.exe can't delete itself.
  foreach ($name in 'releases', 'node', 'git', 'logs', 'current', 'bad-release', 'settings.json', 'will-bot.cmd', 'will-bot.ps1') {
    if (Test-Path "$root\$name") { Remove-Item -Recurse -Force -LiteralPath "$root\$name" }
  }
}
exit $code
