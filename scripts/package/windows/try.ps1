# Installs with the package on a build machine (.github/workflows/package.yml), as a person would, and uninstalls.
param([string]$Installer)
$ErrorActionPreference = 'Stop'
$Root = "$env:USERPROFILE\.team-harness-vm"
$command = "$env:USERPROFILE\.local\bin\team-harness.cmd"
$shortcut = "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Team Harness.lnk"
$env:TEAM_HARNESS_LANGUAGE = 'en'
function Check($ok, $what) { if (-not $ok) { throw "failed: $what" }; Write-Host "ok: $what" }

Start-Process $Installer '/VERYSILENT /SUPPRESSMSGBOXES' -Wait
Check (Test-Path "$Root\package\package.tar") 'the files are there'
Check (Test-Path $shortcut) 'the start menu has it'
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$Root\package\setup.ps1" -NoStart
if ($LASTEXITCODE -ne 0) { Get-Content "$Root\host.log" -Tail 50 -ErrorAction SilentlyContinue; throw "setup.ps1: $LASTEXITCODE" }
if (Test-Path "$Root\restart") {
  $next = (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce').TeamHarness
  Check ($next -like '*setup.ps1*') 'it goes on after a restart'
  Write-Host '::warning::This machine would have to restart, so the rest was not tried.'
  exit 0
}
Check (-not (Test-Path "$Root\package")) 'the files of the package are gone'
$said = (& $command vm) -join "`n"
Write-Host $said
Check ($said -match 'Service: answers') 'the service answers'
Check ((& $command --version) -match "$(git rev-parse --short=7 HEAD)") 'it is this commit, without changes'
# Of the branch of a PR, or main. It is the same version, so nothing changes, but it is downloaded.
$branch = @($env:GITHUB_HEAD_REF | Where-Object { $_ })
$said = (& $command vm update @branch) -join "`n"
Write-Host $said
Check ($LASTEXITCODE -eq 0) 'it can be updated without git'
'team-harness' | & $command vm uninstall --no-backup
Check ($LASTEXITCODE -eq 0) 'uninstalling ends well'
foreach ($i in 1..30) { if (-not (Test-Path $Root)) { break }; Start-Sleep 1 }
Check (-not (Test-Path $Root) -and -not (Test-Path $command) -and -not (Test-Path $shortcut)) 'nothing is left'
exit 0
