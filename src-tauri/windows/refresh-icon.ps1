param([Parameter(Mandatory=$true)][string]$Executable)
$ErrorActionPreference = 'Stop'
$exe = [IO.Path]::GetFullPath($Executable)
if (!(Test-Path -LiteralPath $exe)) { exit 0 }
$shell = New-Object -ComObject WScript.Shell
$paths = @(
  [IO.Path]::Combine([Environment]::GetFolderPath('Desktop'), 'LightRead.lnk'),
  [IO.Path]::Combine([Environment]::GetFolderPath('Programs'), 'LightRead.lnk')
)
foreach ($path in $paths) {
  if (!(Test-Path -LiteralPath $path)) { continue }
  $shortcut = $shell.CreateShortcut($path)
  $shortcut.TargetPath = $exe
  $shortcut.WorkingDirectory = [IO.Path]::GetDirectoryName($exe)
  $shortcut.IconLocation = "$exe,0"
  $shortcut.Save()
}
# NSIS starts 32-bit PowerShell. Sysnative reaches the native Explorer utilities.
$system = if ([Environment]::Is64BitOperatingSystem -and ![Environment]::Is64BitProcess) { 'Sysnative' } else { 'System32' }
$refresh = Join-Path $env:WINDIR "$system\ie4uinit.exe"
if (Test-Path -LiteralPath $refresh) {
  Start-Process $refresh -ArgumentList '-show' -Wait -WindowStyle Hidden
}
