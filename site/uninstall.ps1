# Uninstall continues on Windows (PowerShell 5.1+ / PowerShell 7+)
# Usage:
#   irm https://ankitsamaddar.github.io/cli-continues/uninstall.ps1 | iex
# Optional environment variables:
#   $env:CONTINUES_INSTALL_DIR Override install dir (default: "$HOME\.local\bin")
#   $env:CONTINUES_PURGE       Set to "1" to also delete "$HOME\.continues" cache/config

$ErrorActionPreference = 'Stop'

$InstallDir = if ($env:CONTINUES_INSTALL_DIR) { $env:CONTINUES_INSTALL_DIR } else { Join-Path $HOME '.local\bin' }
$Purge = $env:CONTINUES_PURGE -eq '1'

$Targets = @(
  (Join-Path $InstallDir 'continues.exe'),
  (Join-Path $InstallDir 'continues.exe.old'),
  (Join-Path $InstallDir 'continues.exe.del'),
  (Join-Path $InstallDir 'cont.cmd')
)

$Removed = 0
foreach ($Target in $Targets) {
  if (Test-Path -LiteralPath $Target) {
    try {
      Remove-Item -Force -LiteralPath $Target
      Write-Host "Removed $Target" -ForegroundColor Green
      $Removed++
    } catch {
      # If invoked from continues.exe itself, defer deletion via rename + cmd cleanup
      $Deferred = "$Target.del"
      try {
        Move-Item -Force -LiteralPath $Target -Destination $Deferred
        Start-Process -WindowStyle Hidden -FilePath 'cmd.exe' -ArgumentList "/c ping 127.0.0.1 -n 2 > nul & del /f /q `"$Deferred`"" | Out-Null
        Write-Host "Scheduled removal of $Target" -ForegroundColor Yellow
        $Removed++
      } catch {
        Write-Host "Could not remove ${Target}: $_" -ForegroundColor Red
      }
    }
  }
}

if ($Removed -eq 0) {
  Write-Host "No continues binary found in $InstallDir." -ForegroundColor DarkGray
}

$DataDir = Join-Path $HOME '.continues'
if ($Purge -and (Test-Path $DataDir)) {
  Remove-Item -Recurse -Force -Path $DataDir
  Write-Host "Removed $DataDir" -ForegroundColor Green
} elseif (Test-Path $DataDir) {
  Write-Host "Kept $DataDir (set `$env:CONTINUES_PURGE = '1' to remove cache/config)." -ForegroundColor DarkGray
}

Write-Host 'Uninstall complete.' -ForegroundColor Cyan
