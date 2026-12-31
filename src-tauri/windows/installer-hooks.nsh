; Windows 安装器 (NSIS) 的钩子, 由 tauri.conf.json 的 bundle.windows.nsis.installerHooks 引入。
; 本文件按 UTF-8 编译 (Tauri 调 makensis 时带 -INPUTCHARSET UTF8)。

; 安装器不申请管理员权限 (只给当前用户安装)。读者把安装位置改成 Program Files 这类受保护的文件夹后,
; 每个文件都写不进去, 点「忽略」还会留下一条指向空文件夹、无法卸载的安装记录 (issue #32)。
; 所以在复制文件、写注册表之前先试写一次, 写不进去就说明原因并停下。
; 安装页中止后 NSIS 不让回到上一步 (重新启用按钮也会被它再禁用), 所以提示写的是重新运行。
!macro NSIS_HOOK_PREINSTALL
  ClearErrors
  CreateDirectory "$INSTDIR"
  FileOpen $0 "$INSTDIR\.lightread-write-test" w
  ${If} ${Errors}
    ${If} $LANGUAGE = 2052
      StrCpy $1 "无法写入安装文件夹：$\n$INSTDIR$\n$\n轻阅安装时不申请管理员权限，「Program Files」这类受系统保护的文件夹写不进去。$\n$\n请重新运行安装程序，使用默认文件夹，或换一个你有写入权限的位置。"
    ${ElseIf} $LANGUAGE = 1028
      StrCpy $1 "無法寫入安裝資料夾：$\n$INSTDIR$\n$\n輕閱安裝時不要求系統管理員權限，「Program Files」這類受系統保護的資料夾寫不進去。$\n$\n請重新執行安裝程式，使用預設資料夾，或換一個你有寫入權限的位置。"
    ${Else}
      StrCpy $1 "Setup cannot write to the installation folder:$\n$INSTDIR$\n$\nLightRead installs without administrator rights, so protected folders such as $\"Program Files$\" are not writable.$\n$\nRun Setup again and keep the default folder, or choose another folder you can write to."
    ${EndIf}
    MessageBox MB_OK|MB_ICONSTOP "$1" /SD IDOK
    Abort
  ${EndIf}
  FileClose $0
  Delete "$INSTDIR\.lightread-write-test"
!macroend

; Keep shortcuts on the current executable and refresh Explorer's icon cache after updates.
!macro NSIS_HOOK_POSTINSTALL
  ExecWait '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$ErrorActionPreference = ''SilentlyContinue''; $$exe = [IO.Path]::GetFullPath(''$$INSTDIR\lightread.exe''); if (Test-Path -LiteralPath $$exe) { $$shell = New-Object -ComObject WScript.Shell; $$paths = @([IO.Path]::Combine([Environment]::GetFolderPath(''Desktop''), ''LightRead.lnk''), [IO.Path]::Combine([Environment]::GetFolderPath(''Programs''), ''LightRead.lnk'')); foreach ($$path in $$paths) { if (Test-Path -LiteralPath $$path) { $$shortcut = $$shell.CreateShortcut($$path); $$shortcut.TargetPath = $$exe; $$shortcut.WorkingDirectory = [IO.Path]::GetDirectoryName($$exe); $$shortcut.IconLocation = \"$$exe,0\"; $$shortcut.Save() } }; Start-Process \"$$env:WINDIR\System32\ie4uinit.exe\" -ArgumentList ''-show'' -Wait -WindowStyle Hidden }"'
!macroend
