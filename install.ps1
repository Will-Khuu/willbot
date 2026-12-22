# Installs will-bot on Windows, or repairs and updates an existing install:
#   irm https://raw.githubusercontent.com/Will-Khuu/willbot/release/install.ps1 | iex
# It only downloads the current release and Node. scripts/windows.mjs, inside
# that release, does the rest. Plain ASCII, because Windows PowerShell reads
# files without a marker as ASCII.

# Everything is in a block so a download cut off halfway runs nothing.
& {
  $ErrorActionPreference = 'Stop'
  # The progress bar makes downloads many times slower in Windows PowerShell.
  $ProgressPreference = 'SilentlyContinue'
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  $repo = 'Will-Khuu/willbot'
  $api = if ($env:WILLBOT_API) { $env:WILLBOT_API } else { 'https://api.github.com' }
  $archive = if ($env:WILLBOT_ARCHIVE) { $env:WILLBOT_ARCHIVE } else { 'https://codeload.github.com' }
  $root = if ($env:WILLBOT_HOME) { $env:WILLBOT_HOME } else { "$env:USERPROFILE\.will-bot" }
  $tar = "$env:SystemRoot\System32\tar.exe"

  if ([Environment]::OSVersion.Version.Build -lt 17763 -or -not (Test-Path $tar)) {
    Write-Host 'will-bot needs Windows 10 version 1809 or later.'
    return
  }
  # will-bot would keep the extra rights, and so would every employee.
  $user = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
  if ($user.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -and -not $env:WILLBOT_ALLOW_ADMIN) {
    Write-Host 'Open PowerShell normally, not as administrator, and paste the line again.'
    return
  }

  # Get-FileHash goes missing when Windows PowerShell is started from PowerShell 7.
  function HashOf($file) {
    $stream = [IO.File]::OpenRead($file)
    try { [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($stream)).Replace('-', '') } finally { $stream.Close() }
  }

  Write-Host 'Downloading will-bot...'
  try { $sha = (Invoke-RestMethod "$api/repos/$repo/commits/release").sha } catch { $sha = $null }
  if ($sha -notmatch '^[0-9a-f]{40}$') {
    Write-Host 'Could not reach GitHub. Check your internet connection and try again.'
    return
  }
  # Beside the install, because Windows can't move a folder between drives.
  $tmp = "$root\download-$([Guid]::NewGuid())"
  New-Item -ItemType Directory "$tmp\code", "$tmp\node" | Out-Null
  try {
    Invoke-WebRequest -UseBasicParsing "$archive/$repo/tar.gz/$sha" -OutFile "$tmp\code.tar.gz"
    & $tar -xzf "$tmp\code.tar.gz" -C "$tmp\code" --strip-components 1
    if ($LASTEXITCODE) { throw 'The will-bot download is damaged. Try again.' }

    $node = (Get-Content -Raw "$tmp\code\scripts\windows-downloads.json" | ConvertFrom-Json).node
    $nodeDir = "$root\node\$($node.version)"
    if (-not (Test-Path "$nodeDir\node.exe")) {
      $arch = if ("$env:PROCESSOR_ARCHITECTURE $env:PROCESSOR_ARCHITEW6432" -match 'ARM64') { 'arm64' } else { 'x64' }
      Invoke-WebRequest -UseBasicParsing $node.$arch.url -OutFile "$tmp\node.zip"
      if ((HashOf "$tmp\node.zip") -ne $node.$arch.sha256) { throw 'The Node download is damaged. Try again.' }
      & $tar -xf "$tmp\node.zip" -C "$tmp\node" --strip-components 1
      if ($LASTEXITCODE) { throw 'The Node download is damaged. Try again.' }
      New-Item -ItemType Directory -Force "$root\node" | Out-Null
      Move-Item "$tmp\node" $nodeDir
    }
    # Any failure in here is explained by the script itself.
    & "$nodeDir\node.exe" "$tmp\code\scripts\windows.mjs" setup
  } catch {
    Write-Host $_.Exception.Message
  } finally {
    Remove-Item -Recurse -Force -LiteralPath $tmp -ErrorAction SilentlyContinue
  }
}
