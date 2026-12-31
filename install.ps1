# Installs Team Harness on Windows, in a Linux virtual machine of its own (D-122). Running it again upgrades, or goes on
# where it stopped. In an ordinary PowerShell window, in this directory:
#   powershell -ExecutionPolicy Bypass -File .\install.ps1 [-Prefix <directory>] [-NoStart]
# -Prefix: where the command goes, ~\.local by default. -NoStart: does not open the setup wizard.
# What needs an administrator is done by the same script in a second window, once (-Prepare). src\host\install.ts does the
# rest, as on a Mac.
# Works with the PowerShell 5.1 of Windows. That needs the BOM at the start of this file, and no quotation marks in
# arguments of programs: it breaks them.
param([string]$Prefix = '', [switch]$NoStart, [switch]$Prepare, [string]$Root = "$env:USERPROFILE\.team-harness-vm", [string]$User = '', [string]$Language = $env:TEAM_HARNESS_LANGUAGE)
$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'

# Same as in install.sh.
$NodeOk = 'a>=26||(a===24&&b>=14)||(a===22&&b>=21)'
$NodeLine = 'v24'
$Name = 'TeamHarness' # the scheduled task and the firewall rule; src\host\system.ts knows it
$Protected = "$env:ProgramFiles\Team Harness" # only an administrator can change it; src\host\system.ts deletes it
# Gives the task the rights of an ordinary window, see there. Another source is another file, so a change arrives also
# while the one from before is running.
$LimitedSource = "$PSScriptRoot\src\host\limited.cs"
$Limited = "$Protected\limited-$((Get-FileHash -LiteralPath $LimitedSource -Algorithm SHA256).Hash.Substring(0, 12)).exe"
$Node = "$Root\node\node.exe"
$System = "$env:SystemRoot\System32"
$Qemu = "$env:ProgramFiles\qemu\qemu-system-x86_64.exe"
$QemuSetup = "$Root\qemu-w64-setup-20261218.exe" # 11.2.0
$QemuSum = 'ce9e978ccf715a9cb987c7097ce7e99eb60567af771672eb215895943e89e3e0fa86dafa21394cd4dcfcb9b3f796515c43daa3dd1bef8983917bcc0466a6d2c8'

if (-not $Language) { $Language = [Globalization.CultureInfo]::CurrentUICulture.Name }
$env:TEAM_HARNESS_LANGUAGE = if ($Language -like 'zh*') { 'zh' } else { 'en' }
function T($en, $zh) { if ($env:TEAM_HARNESS_LANGUAGE -eq 'zh') { $zh } else { $en } }
function Step($t) { Write-Host "`n$t" -ForegroundColor Cyan }
function Say($t) { Write-Host "  $t" }
function Ok($t) { Write-Host "  $([char]0x2713) $t" }
function Warn($t) { Write-Host "  ! $t" -ForegroundColor Yellow }
function Fail($t, $fix) {
  Write-Host "  $([char]0x2717) $t" -ForegroundColor Red
  if ($fix) { Write-Host "    $(T 'How to fix it: ' '处理方法：')$fix" }
  exit 1
}

function QemuWorks { (Test-Path $Qemu) -and ("$(& $Qemu --version)" -match 'version (\d+\.\d+\.\d+)') -and ([version]$Matches[1] -ge [version]'11.1.1') }
function QemuLoaded($file = $QemuSetup) { (Test-Path $file) -and (Get-FileHash $file -Algorithm SHA512).Hash -eq $QemuSum }
function Missing {
  if (-not (QemuWorks)) { 'qemu' }
  if ((Get-CimInstance Win32_OptionalFeature -Filter "Name='HypervisorPlatform'").InstallState -ne 1) { 'hypervisor' }
  if (-not (Test-Path $Limited) -or (Get-ScheduledTask -TaskName $Name -ErrorAction SilentlyContinue).Actions.Execute -ne $Limited) { 'task' }
  if (-not (Get-NetFirewallRule -Name $Name -ErrorAction SilentlyContinue)) { 'firewall' }
}

# As administrator, who may be another person: $Root and $User are those of the one who installs.
if ($Prepare) {
  try {
    Write-Host (T 'Preparing Windows for Team Harness. This window closes by itself.' '正在为 Team Harness 准备 Windows，完成后窗口会自动关闭。')
    New-Item -ItemType Directory -Force $Protected | Out-Null
    Remove-Item "$Protected\prepare.error" -ErrorAction SilentlyContinue
    $missing = @(Missing)
    if ($missing -contains 'qemu') {
      # Checked and run from where no other program of this person can exchange it in between.
      $setup = "$Protected\qemu-setup.exe"
      Copy-Item $QemuSetup $setup -Force
      if (-not (QemuLoaded $setup)) { throw 'the checksum of QEMU is wrong' }
      Start-Process $setup '/S' -Wait
      Remove-Item $setup -ErrorAction SilentlyContinue
    }
    if ($missing -contains 'hypervisor') {
      Enable-WindowsOptionalFeature -Online -FeatureName HypervisorPlatform -All -NoRestart | Out-Null
    }
    # Starts with the computer, without anyone logged in and without storing the password (S4U). A task ends after three
    # days and gets little of the processor and the disk unless told otherwise. Until everything is installed, there is
    # no file named command, and nothing starts.
    $line = '/d /s /c "set "TEAM_HARNESS_LANGUAGE={1}" & if exist "{0}\command" "{2}" --disable-warning=ExperimentalWarning "{0}\launch.ts" run >> "{0}\host.log" 2>&1"' -f $Root, $env:TEAM_HARNESS_LANGUAGE, $Node
    if (-not (Test-Path $Limited)) {
      Add-Type -LiteralPath $LimitedSource -OutputAssembly $Limited -OutputType ConsoleApplication
    }
    $task = @{
      Action = New-ScheduledTaskAction -Execute $Limited -Argument $line -WorkingDirectory $Root
      Trigger = New-ScheduledTaskTrigger -AtStartup
      Principal = New-ScheduledTaskPrincipal -UserId $User -LogonType S4U -RunLevel Limited
      Settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -Priority 4
    }
    Register-ScheduledTask -TaskName $Name -Force @task | Out-Null
    # One that is still running stays until the next time.
    Get-ChildItem "$Protected\limited*.exe" | Where-Object { $_.FullName -ne $Limited } | Remove-Item -ErrorAction SilentlyContinue
    # The person who installs may start it too, for team-harness vm start.
    $tasks = New-Object -ComObject Schedule.Service
    $tasks.Connect()
    $tasks.GetFolder('\').GetTask($Name).SetSecurityDescriptor("D:(A;;FA;;;BA)(A;;FA;;;SY)(A;;GRGX;;;$User)", 0)
    # ssh.exe opens the ports, always on one internal address (src\host\relay.ts); which ones is decided in the settings
    # of the service. The networks are those of src\host\network.ts.
    $rule = @{
      Name = $Name; DisplayName = 'Team Harness'; Direction = 'Inbound'; Action = 'Allow'; Protocol = 'TCP'
      Program = "$System\OpenSSH\ssh.exe"; LocalPort = '1024-65535'
      RemoteAddress = '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10', 'fc00::/7'
    }
    Remove-NetFirewallRule -Name $Name -ErrorAction SilentlyContinue
    New-NetFirewallRule @rule | Out-Null
    exit 0
  } catch {
    [IO.File]::WriteAllText("$Protected\prepare.error", "$_")
    exit 1
  }
}

Step (T 'Checking the requirements' '检查依赖')
$windows = Get-CimInstance Win32_OperatingSystem
if ($env:PROCESSOR_ARCHITECTURE -ne 'AMD64') { Fail (T 'Only computers with an Intel or AMD processor are supported' '只支持 Intel 或 AMD 处理器的电脑') (T 'Install Team Harness on another computer' '在另一台电脑上安装 Team Harness') }
if ([int]$windows.BuildNumber -lt 19045) { Fail (T "$($windows.Caption) $($windows.BuildNumber) is not supported" "不支持 $($windows.Caption) $($windows.BuildNumber)") (T 'Update to Windows 10 22H2 or Windows 11' '升级到 Windows 10 22H2 或 Windows 11') }
$computer = Get-CimInstance Win32_ComputerSystem
$processor = Get-CimInstance Win32_Processor | Select-Object -First 1
# With a hypervisor running, Windows does not see the setting of the firmware any more.
if (-not $computer.HypervisorPresent -and -not $processor.VirtualizationFirmwareEnabled) { Fail (T 'Virtualization is turned off on this computer' '这台电脑没有打开虚拟化') (T 'Turn on Intel VT-x or AMD-V (SVM) in the BIOS, then run this again' '在 BIOS 中打开 Intel VT-x 或 AMD-V（SVM），再重新运行') }
# A package gets updates without it (src\host\versions.ts).
if (-not $env:TH_HOST_PACKAGE -and -not (Get-Command git.exe -ErrorAction SilentlyContinue)) { Fail (T 'Git is not installed' '没有安装 Git') (T 'Run winget install Git.Git, open a new window and run this again' '运行 winget install Git.Git，打开新窗口后重新运行') }
if (-not (Test-Path "$System\OpenSSH\ssh.exe")) { Fail (T 'The OpenSSH client of Windows is not installed' '没有安装 Windows 自带的 OpenSSH 客户端') (T 'Add "OpenSSH Client" under Settings > System > Optional features' '在“设置 > 系统 > 可选功能”中添加“OpenSSH 客户端”') }
if (-not (Test-Path "$Root\vm\th")) {
  if ((Get-PSDrive $Root.Substring(0, 1)).Free -lt 15GB) { Fail (T 'Less than 15 GB of disk space is free' '可用磁盘空间不足 15 GB') (T 'Free some space and try again' '清理磁盘后重试') }
  # The admin console is always there, and nothing would say why it does not open.
  $taken = Get-NetTCPConnection -State Listen -LocalPort 17788 -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($taken) {
    $who = (Get-Process -Id $taken.OwningProcess -ErrorAction SilentlyContinue).ProcessName
    Fail (T 'Port 17788 is in use' '端口 17788 已被占用') (T "Quit the program that uses it: $who" "退出占用它的程序：$who")
  }
}
New-Item -ItemType Directory -Force $Root | Out-Null

# curl does not know the proxy that is set in Windows. It is not put into the environment, because what is started from
# here would then keep it after it has changed.
$via = @()
$set = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'
if (-not $env:HTTPS_PROXY -and $set.ProxyEnable -eq 1 -and $set.ProxyServer) {
  $address = $set.ProxyServer
  if ($address -match 'https?=([^;]+)') { $address = $Matches[1] }
  $via = '--proxy', "http://$($address -replace '^https?://', '')"
}

$missing = @(Missing)
if ($missing) {
  if (($missing -contains 'qemu') -and -not (QemuLoaded)) {
    Say (T 'Downloading QEMU, which runs the virtual machine (190 MB)' '正在下载 QEMU，用于运行虚拟机（190 MB）')
    # On a bad line the download breaks off again and again; each round goes on where the last one stopped.
    foreach ($i in 1..20) {
      & "$System\curl.exe" -fL --progress-bar @via -C - -o $QemuSetup 'https://qemu.weilnetz.de/w64/2026/qemu-w64-setup-20261218.exe'
      if ($LASTEXITCODE -eq 0 -or (QemuLoaded)) { break }
      Start-Sleep 2
    }
    if (-not (QemuLoaded)) {
      # One with the wrong content cannot be continued: it is complete, or the server refuses.
      if ($LASTEXITCODE -in 0, 22, 33) { Remove-Item $QemuSetup -ErrorAction SilentlyContinue }
      Fail (T 'QEMU cannot be downloaded, or its checksum is wrong' '无法下载 QEMU，或校验值不对') (T 'Check that this computer can open https://qemu.weilnetz.de, then run this again; it goes on where it stopped' '确认这台电脑能打开 https://qemu.weilnetz.de，再重新运行，会从中断的地方继续')
    }
  }
  Say (T 'Installing QEMU, turning on the hypervisor of Windows, and setting up the start with the computer and the firewall. Windows asks you to allow it' '正在安装 QEMU、打开 Windows 的虚拟化功能、设置开机自动启动和防火墙。Windows 会请你确认')
  $hypervisor = $missing -contains 'hypervisor'
  $me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $why = ''
  try { Start-Process powershell.exe -Verb RunAs -Wait -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Prepare -Root `"$Root`" -User $me -Language $env:TEAM_HARNESS_LANGUAGE" }
  catch { $why = "$_" }
  if (-not $why -and (Test-Path "$Protected\prepare.error")) { $why = [IO.File]::ReadAllText("$Protected\prepare.error") }
  $missing = @(Missing)
  if ($hypervisor -and ($missing -notcontains 'hypervisor')) { Set-Content "$Root\restart" 'Windows has to restart first' }
  if (($missing -contains 'qemu') -or ($missing -contains 'hypervisor')) { Fail "$(T 'Windows could not be prepared: ' '未能准备好 Windows：')$why" (T 'Run this again and allow it when Windows asks' '重新运行，并在 Windows 询问时选择“是”') }
  if ($missing) { Warn "$(T 'Starting with the computer or the firewall could not be set up; run this again to try once more: ' '未能设置开机自动启动或防火墙，重新运行可以再试：')$why" }
  Remove-Item $QemuSetup -ErrorAction SilentlyContinue
}
# Written when the hypervisor was turned on. Shutting down and turning on again is not a restart for Windows.
if (Test-Path "$Root\restart") {
  if ((Get-Item "$Root\restart").LastWriteTime -gt $windows.LastBootUpTime) {
    Step (T 'Restart Windows now' '现在请重启 Windows')
    Say (T 'Choose Restart, not Shut down. Then run this again to go on.' '请选择“重启”，不要选“关机”。重启后重新运行，会从这里继续。')
    exit 0
  }
  Remove-Item "$Root\restart"
}
if (-not (Get-CimInstance Win32_ComputerSystem).HypervisorPresent) { Fail (T 'The hypervisor of Windows is not running' 'Windows 的虚拟化功能没有运行') (T 'Restart Windows. If that does not help, turn on Intel VT-x or AMD-V (SVM) in the BIOS' '重启 Windows；仍然不行时，在 BIOS 中打开 Intel VT-x 或 AMD-V（SVM）') }

function NodeWorks {
  if (-not (Test-Path $Node)) { return $false }
  & $Node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(${NodeOk}?0:1)"
  $LASTEXITCODE -eq 0
}
if (-not $Prefix) { $Prefix = "$env:USERPROFILE\.local" }
$Prefix = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Prefix)
$command = "$Prefix\bin\team-harness.cmd"
if (-not (NodeWorks)) {
  $new = "$Root\node.next"
  # A package has brought one along (scripts\package.ts).
  $ready = "$env:TH_HOST_PACKAGE\node"
  if (-not $env:TH_HOST_PACKAGE) {
    Say (T "Downloading Node.js $($NodeLine.Substring(1)), only for Team Harness" "正在下载 Node.js $($NodeLine.Substring(1))，仅供 Team Harness 使用")
    $from = "https://nodejs.org/dist/latest-$NodeLine.x"
    Remove-Item $new -Recurse -Force -ErrorAction SilentlyContinue
    New-Item -ItemType Directory $new | Out-Null
    $help = T 'Check that this computer can open https://nodejs.org, then run this again' '确认这台电脑能打开 https://nodejs.org，再重新运行'
    & "$System\curl.exe" -fsSL --retry 3 @via -o "$new\sums" "$from/SHASUMS256.txt"
    if ($LASTEXITCODE -ne 0) { Fail (T 'Cannot download Node.js' '无法下载 Node.js') $help }
    $sum, $file = (Get-Content "$new\sums" | Where-Object { $_ -match '^[0-9a-f]{64}  node-v[0-9.]+-win-x64\.zip$' } | Select-Object -First 1) -split '  '
    & "$System\curl.exe" -fL --progress-bar --retry 3 @via -o "$new\node.zip" "$from/$file"
    if ($LASTEXITCODE -ne 0) { Fail (T 'Cannot download Node.js' '无法下载 Node.js') $help }
    if ((Get-FileHash "$new\node.zip" -Algorithm SHA256).Hash -ne $sum) { Fail (T 'The checksum of Node.js is wrong' 'Node.js 的校验值不对') $help }
    & "$System\tar.exe" -xf "$new\node.zip" -C $new
    if ($LASTEXITCODE -ne 0) { Fail (T 'Node.js cannot be unpacked' '无法解压 Node.js') $help }
    $ready = "$new\$($file -replace '\.zip$', '')"
  }
  # Windows does not replace a program that is running. If one does not end, this stops here with everything in place.
  if ((Test-Path $Node) -and (Test-Path $command)) {
    & $command vm stop
    Get-Process node -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $Node } | Wait-Process -Timeout 60
  }
  if (Test-Path "$Root\node") { Remove-Item "$Root\node" -Recurse -Force }
  Move-Item $ready "$Root\node"
  Remove-Item $new -Recurse -Force -ErrorAction SilentlyContinue
}
Ok "Node.js $(& $Node -p process.versions.node)"

Step (T 'Installing' '安装')
& $Node --disable-warning=ExperimentalWarning "$PSScriptRoot\src\host\install.ts" $Prefix
if ($LASTEXITCODE -ne 0) { exit 1 }
$version = & $command --version
Ok (T "Installed team-harness $version in $Prefix\bin" "已安装 team-harness $version 到 $Prefix\bin")

if (($env:Path -split ';') -notcontains "$Prefix\bin") {
  $key = Get-Item 'HKCU:\Environment'
  # Other entries may contain variables, which would be lost by reading them the usual way.
  $path = "$($key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames))"
  if (($path -split ';') -notcontains "$Prefix\bin") {
    Set-ItemProperty 'HKCU:\Environment' Path ("$($path.TrimEnd(';'));$Prefix\bin".TrimStart(';')) -Type ExpandString
    # Tells other programs that something has changed there.
    [Environment]::SetEnvironmentVariable('TEAM_HARNESS_CHANGED', $null, 'User')
  }
  Ok (T "Added $Prefix\bin to PATH. This takes effect in new windows" "已将 $Prefix\bin 添加到 PATH，在新打开的窗口中生效")
}

Step (T 'Checking the runtime environment' '检查运行环境')
& $command doctor --fix
if ($LASTEXITCODE -ne 0) { Warn (T 'Not everything could be repaired; you can go on in the setup wizard' '部分问题未能自动修复，可以在安装向导中继续处理') }
if (-not $NoStart -and -not [Console]::IsOutputRedirected) {
  Step (T 'Opening the setup wizard' '打开安装向导')
  & $command
  exit $LASTEXITCODE
}
Step (T 'Installed' '安装完成')
Say (T 'Run team-harness in a new window to open the setup wizard.' '在新窗口中运行 team-harness 打开安装向导。')
