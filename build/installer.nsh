; Layr: die im Installer gewählte Sprache (1031 = Deutsch, 1033 = English) für den ersten Start merken
!macro customInstall
  FileOpen $0 "$INSTDIR\resources\install-language.txt" w
  FileWrite $0 "$LANGUAGE"
  FileClose $0

  ; Markdown and Word: only offered under "Open with". electron-builder's fileAssociations would also write the
  ; default value of ".ext" and so claim the type (APP_ASSOCIATE in FileAssociation.nsh); that value is never touched here.
  !insertmacro layrOpenWith "md" "Layr.Markdown" "Markdown-Dokument" "file-md.ico"
  !insertmacro layrOpenWith "markdown" "Layr.Markdown" "Markdown-Dokument" "file-md.ico"
  !insertmacro layrOpenWith "docx" "Layr.Docx" "Word-Dokument" "file-docx.ico"
  !insertmacro UPDATEFILEASSOC
!macroend

; the .ico files are put there by package.json win.extraResources
!macro layrOpenWith EXT PROGID DESCRIPTION ICON
  WriteRegStr SHELL_CONTEXT "Software\Classes\${PROGID}" "" "${DESCRIPTION}"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${PROGID}\DefaultIcon" "" "$INSTDIR\resources\${ICON}"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${PROGID}\shell\open\command" "" '"$appExe" "%1"'
  WriteRegNone SHELL_CONTEXT "Software\Classes\.${EXT}\OpenWithProgids" "${PROGID}"
!macroend

; APP_UNASSOCIATE removes the entry under OpenWithProgids and the ProgID, nothing else
!macro customUnInstall
  !insertmacro APP_UNASSOCIATE "md" "Layr.Markdown"
  !insertmacro APP_UNASSOCIATE "markdown" "Layr.Markdown"
  !insertmacro APP_UNASSOCIATE "docx" "Layr.Docx"
  !insertmacro UPDATEFILEASSOC
!macroend
