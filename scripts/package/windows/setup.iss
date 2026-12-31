; The installer for Windows (D-125), built by scripts/package.ts with Inno Setup 6. It only puts the files into the home
; directory, without an administrator, and then setup.ps1 does the rest in a window.
[Setup]
AppId=TeamHarness
AppName=Team Harness
AppVersion={#Version}
AppVerName=Team Harness {#Version}
AppPublisher=Team Harness
DefaultDirName={%USERPROFILE}\.team-harness-vm\package
PrivilegesRequired=lowest
ArchitecturesAllowed=x64os
ArchitecturesInstallIn64BitMode=x64os
MinVersion=10.0.19045
; team-harness vm uninstall deletes everything, after a backup.
Uninstallable=no
DisableWelcomePage=no
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableReadyPage=yes
DisableFinishedPage=yes
ShowLanguageDialog=no
WizardStyle=modern
Compression=lzma2
SolidCompression=yes
OutputBaseFilename=setup

[Languages]
Name: "en"; MessagesFile: "compiler:Default.isl"
Name: "zh"; MessagesFile: "compiler:Default.isl,zh.isl"

[Messages]
en.WelcomeLabel1=Install Team Harness
en.WelcomeLabel2=Team Harness runs in a Linux virtual machine of its own on this computer.%n%nA PowerShell window opens and does the work: it downloads up to 900 MB and creates the virtual machine. Windows asks you once to allow changes, and may have to restart; the installation goes on when you have logged in again. The setup wizard opens in the browser when it is done.%n%nIt needs 15 GB of free disk space, and virtualization turned on in the BIOS.

[Files]
Source: "{#Work}\package.tar"; DestDir: "{app}"; Flags: ignoreversion
Source: "setup.ps1"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
; src/host/package.ts knows the name. The window stays open, so that an error can be read.
Name: "{userprograms}\Team Harness"; Filename: "{cmd}"; Parameters: "/k """"{%USERPROFILE}\.local\bin\team-harness.cmd"""""; WorkingDir: "{%USERPROFILE}"

[Run]
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\setup.ps1"""; Flags: nowait skipifsilent
