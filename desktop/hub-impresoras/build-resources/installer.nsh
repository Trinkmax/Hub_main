; HUB Impresoras: al desinstalar (no al actualizar), sacar el arranque con Windows que deja la app.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "HUB Impresoras"
  ${endIf}
!macroend
