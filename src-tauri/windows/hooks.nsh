; Remove the per-user file associations, file-type icons and Explorer thumbnail handler that
; Settings > Files may have registered.
!macro NSIS_HOOK_PREUNINSTALL
  ExecWait '"$INSTDIR\hyper3dviewer.exe" --unregister'
!macroend
