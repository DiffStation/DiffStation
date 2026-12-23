; Extra steps for the Windows installer (electron-builder includes this file; see electron-builder.yml).
; "Open in DiffStation" in File Explorer's right-click menu, for folders and folder backgrounds.
; Per user (HKCU), the same keys the app's Settings → Windows switch writes
; (src/main/windows/explorerMenu.ts), so that switch shows and changes what the installer did.
; Updates leave the keys alone, so turning the menu off in Settings sticks.

!macro customInstall
  ${ifNot} ${isUpdated}
    WriteRegStr HKCU "Software\Classes\Directory\shell\DiffStation" "" "Open in DiffStation"
    WriteRegStr HKCU "Software\Classes\Directory\shell\DiffStation" "Icon" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
    WriteRegStr HKCU "Software\Classes\Directory\shell\DiffStation\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%V"'
    WriteRegStr HKCU "Software\Classes\Directory\Background\shell\DiffStation" "" "Open in DiffStation"
    WriteRegStr HKCU "Software\Classes\Directory\Background\shell\DiffStation" "Icon" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
    WriteRegStr HKCU "Software\Classes\Directory\Background\shell\DiffStation\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%V"'
  ${endIf}
!macroend

!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegKey HKCU "Software\Classes\Directory\shell\DiffStation"
    DeleteRegKey HKCU "Software\Classes\Directory\Background\shell\DiffStation"
  ${endIf}
!macroend
