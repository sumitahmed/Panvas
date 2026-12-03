; Panvas Windows "Open with Panvas" & Explorer registration
; Uses SHCTX so per-user installs write HKCU and per-machine installs write HKLM
; without overriding the user's existing default PDF/Office applications.

!macro _PanvasRegisterOpenWithExt EXT
  WriteRegStr SHCTX "Software\Classes\${EXT}\OpenWithList\Panvas.exe" "" ""
  WriteRegStr SHCTX "Software\Classes\${EXT}\OpenWithProgids" "Panvas.Document" ""
!macroend

!macro _PanvasUnregisterOpenWithExt EXT
  DeleteRegKey SHCTX "Software\Classes\${EXT}\OpenWithList\Panvas.exe"
  DeleteRegValue SHCTX "Software\Classes\${EXT}\OpenWithProgids" "Panvas.Document"
!macroend

!macro customInstall
  WriteRegStr SHCTX "Software\Classes\Applications\Panvas.exe" "FriendlyAppName" "Panvas"
  WriteRegStr SHCTX "Software\Classes\Applications\Panvas.exe\DefaultIcon" "" "$INSTDIR\Panvas.exe,0"
  WriteRegStr SHCTX "Software\Classes\Applications\Panvas.exe\shell\open" "FriendlyAppName" "Open with Panvas"
  WriteRegStr SHCTX "Software\Classes\Applications\Panvas.exe\shell\open\command" "" "$\"$INSTDIR\Panvas.exe$\" $\"%1$\""

  WriteRegStr SHCTX "Software\Classes\Applications\Panvas.exe\SupportedTypes" ".pdf" ""
  WriteRegStr SHCTX "Software\Classes\Applications\Panvas.exe\SupportedTypes" ".docx" ""
  WriteRegStr SHCTX "Software\Classes\Applications\Panvas.exe\SupportedTypes" ".pptx" ""
  WriteRegStr SHCTX "Software\Classes\Applications\Panvas.exe\SupportedTypes" ".one" ""
  WriteRegStr SHCTX "Software\Classes\Applications\Panvas.exe\SupportedTypes" ".onepkg" ""
  WriteRegStr SHCTX "Software\Classes\Applications\Panvas.exe\SupportedTypes" ".onetoc2" ""

  WriteRegStr SHCTX "Software\Classes\Panvas.Document" "" "Panvas Document"
  WriteRegStr SHCTX "Software\Classes\Panvas.Document\DefaultIcon" "" "$INSTDIR\Panvas.exe,0"
  WriteRegStr SHCTX "Software\Classes\Panvas.Document\shell\open" "FriendlyAppName" "Open with Panvas"
  WriteRegStr SHCTX "Software\Classes\Panvas.Document\shell\open\command" "" "$\"$INSTDIR\Panvas.exe$\" $\"%1$\""

  !insertmacro _PanvasRegisterOpenWithExt ".pdf"
  !insertmacro _PanvasRegisterOpenWithExt ".docx"
  !insertmacro _PanvasRegisterOpenWithExt ".pptx"
  !insertmacro _PanvasRegisterOpenWithExt ".one"
  !insertmacro _PanvasRegisterOpenWithExt ".onepkg"
  !insertmacro _PanvasRegisterOpenWithExt ".onetoc2"

  ; Notify Windows Shell / Explorer of association changes (SHCNE_ASSOCCHANGED = 0x08000000)
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro customUnInstall
  DeleteRegKey SHCTX "Software\Classes\Applications\Panvas.exe"
  DeleteRegKey SHCTX "Software\Classes\Panvas.Document"

  !insertmacro _PanvasUnregisterOpenWithExt ".pdf"
  !insertmacro _PanvasUnregisterOpenWithExt ".docx"
  !insertmacro _PanvasUnregisterOpenWithExt ".pptx"
  !insertmacro _PanvasUnregisterOpenWithExt ".one"
  !insertmacro _PanvasUnregisterOpenWithExt ".onepkg"
  !insertmacro _PanvasUnregisterOpenWithExt ".onetoc2"

  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend
