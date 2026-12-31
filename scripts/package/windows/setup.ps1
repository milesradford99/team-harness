# Runs in a PowerShell window once setup.iss has put it into ~\.team-harness-vm\package: installs everything, restarts
# Windows if necessary, and goes on after that. In an ordinary window; install.ps1 asks for an administrator itself.
# -NoStart: does not ask anything, restart or open the setup wizard.
# Works with the PowerShell 5.1 of Windows, which needs the BOM at the start of this file.
param([switch]$NoStart)
$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'
$Package = $PSScriptRoot
$Root = Split-Path $Package
$Host.UI.RawUI.WindowTitle = 'Team Harness'
if (-not $env:TEAM_HARNESS_LANGUAGE) { $env:TEAM_HARNESS_LANGUAGE = if ([Globalization.CultureInfo]::CurrentUICulture.Name -like 'zh*') { 'zh' } else { 'en' } }
function T($en, $zh) { if ($env:TEAM_HARNESS_LANGUAGE -eq 'zh') { $zh } else { $en } }
function Ask($t) { if (-not $NoStart) { Read-Host "`n$t" | Out-Null } }

# This directory is deleted at the end.
Set-Location $env:USERPROFILE
$tar = "$Package\package.tar"
if (Test-Path $tar) {
  foreach ($part in 'source', 'node') { if (Test-Path "$Package\$part") { Remove-Item "$Package\$part" -Recurse -Force } }
  & "$env:SystemRoot\System32\tar.exe" -xf $tar -C $Package
  if ($LASTEXITCODE -ne 0) {
    Ask (T 'The files cannot be unpacked. Free some disk space and open the installer again. Press Enter to close' '无法解压文件。清理磁盘后重新打开安装包。按回车键关闭')
    exit 1
  }
  Remove-Item $tar
}

$shell = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
$env:TH_HOST_PACKAGE = $Package
& $shell -NoProfile -ExecutionPolicy Bypass -File "$Package\source\install.ps1" -NoStart
$code = $LASTEXITCODE
if ($code -ne 0) {
  Ask (T 'The installation was not completed. Solve the problem above, then open the installer again to go on from here. Press Enter to close' '安装未完成。处理上面的问题后，重新打开安装包，会从这里继续。按回车键关闭')
  exit $code
}
if (Test-Path "$Root\restart") {
  # Once, when this person logs in the next time.
  $next = "`"$shell`" -NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`""
  $once = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce'
  if (-not (Test-Path $once)) { New-Item $once | Out-Null }
  Set-ItemProperty $once TeamHarness $next
  Ask (T 'Save your work in other programs, then press Enter to restart Windows. The installation goes on when you have logged in again' '请先保存其他程序中的内容，再按回车键重启 Windows。重新登录后，安装会自动继续')
  if (-not $NoStart) { & "$env:SystemRoot\System32\shutdown.exe" /r /t 0 }
  exit 0
}
Remove-Item Env:\TH_HOST_PACKAGE
Remove-Item $Package -Recurse -Force
if (-not $NoStart) {
  & "$env:USERPROFILE\.local\bin\team-harness.cmd"
  if ($LASTEXITCODE -ne 0) { Ask (T 'Press Enter to close' '按回车键关闭') }
}
