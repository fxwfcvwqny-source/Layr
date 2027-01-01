# Datenschutz / Privacy – Layr

Stand: Dezember 2026 · English version below.

## Deutsch

Layr ist eine Desktop-App für PDF-Dateien. Layr hat kein Konto, keine Telemetrie und keine Werbung. Layr sendet keine Nutzungsdaten.

- **Auf deinem Gerät:** Geöffnete PDFs, Notizen, Einstellungen, Unterschriften, dein eigenes Wörterbuch und die Liste „Zuletzt geöffnet“ bleiben auf deinem Gerät.
- **Automatisch gespeichert:** Neue und zusammengeführte Dokumente speichert Layr automatisch (Schalter „Automatisch speichern“, standardmäßig an) im Ordner „Dokumente“ oder im zuletzt benutzten Ordner. Der Name ist frei, vorhandene Dateien werden nie ersetzt. Geöffnete Dateien speichert Layr an ihrem Ort. Der Schalter schaltet das ab.
- **Word-Dateien:** `.docx`-Dateien liest und bearbeitet Layr nur lokal auf deinem Gerät. Gespeichert wird immer eine Kopie an dem Ort, den du wählst; die geöffnete Datei bleibt unverändert. Der Inhalt eines mit Layr eingefügten Textfelds steht in der Datei als reiner Text im Alternativtext des Bildes, auch wenn das Bild in Word zugeschnitten oder verdeckt wird. Beim Anzeigen und Bearbeiten wird nichts aus dem Netz geladen; für Links gilt dasselbe wie in Markdown-Dateien. Nicht gespeicherte Änderungen an Word-Dokumenten bleiben zur Wiederherstellung nach einem Absturz als Entwurf im selben Ordner wie die Markdown-Entwürfe und werden gelöscht, sobald du eine Kopie speicherst oder verwirfst. Stürzt die Word-Bearbeitung ab, bleibt der letzte Entwurf erhalten, auch wenn du ohne Speichern schließt. Notizen zu Markdown- und Word-Dateien speichert Layr in der App auf deinem Gerät, nicht in der Datei.
- **Markdown-Entwürfe:** Markdown-Dateien speichert Layr direkt in die Datei, solange „Automatisch speichern“ an ist. Text, der sich nicht speichern ließ (oder bei ausgeschaltetem Speichern), bleibt mit dem Dateipfad als Entwurf im Benutzerordner von Layr auf deinem Gerät und wird wiederhergestellt. Der Entwurf wird gelöscht, sobald du speicherst oder verwirfst. Ließ er sich zweimal nicht wiederherstellen, fragt Layr einmal, ob er behalten oder gelöscht werden soll. **Beim Deinstallieren bleiben Entwürfe der GitHub-Version erhalten.** Du findest sie im Ordner `md-drafts`: unter Windows in `%APPDATA%\Layr\md-drafts`, unter Linux in `~/.config/PDF-Werkbank/md-drafts`. Dort kannst du sie selbst löschen.
- **Mikrofon:** Layr nimmt nur auf, solange du das Diktieren selbst startest. Die Spracherkennung läuft lokal mit sherpa-onnx. Audio und erkannter Text verlassen das Gerät nicht.
- **Netzzugriff:** Wenn du es auslöst, lädt Layr in zwei Fällen Dateien herunter:
  1. Deutsches Wörterbuch laden: von registry.npmjs.org (ca. 1 MB).
  2. Sprachmodell laden: von github.com, Projekt fxwfcvwqny-source/Layr. Du wählst eines von zwei Modellen und stimmst jedem einzeln zu: Parakeet Ultra (ca. 490 MB) oder OpenAI Whisper turbo (ca. 560 MB). Alternativ lädst du das Modellpaket mit „Modell aus Datei laden“ von deinem Gerät, ohne Netzzugriff. Es wird mit denselben Prüfsummen geprüft.

  Der Server sieht dabei deine IP-Adresse und die Kennung „Layr“ als User-Agent. Jede Datei wird vor der Nutzung mit einer Prüfsumme (SHA-512 bzw. SHA-256) geprüft.

  Die Store- und die Flatpak-Version verbinden sich nur in diesen zwei Fällen mit dem Internet. Die GitHub-Version sucht außerdem selbst nach Updates und lädt sie herunter, wenn du im Update-Hinweis auf „Jetzt installieren“ klickst oder „Updates selbst installieren“ eingeschaltet ist (standardmäßig an). Beides lässt sich abschalten, siehe Hinweis unten.
- **Links in Markdown-Dateien:** Beim Anzeigen einer Markdown-Datei wird nichts aus dem Netz geladen, auch keine Bilder. Einen Link (https, http, mailto) übergibt Layr erst an deinen Browser bzw. dein Mailprogramm, wenn du die vollständige Adresse gesehen und auf „Öffnen“ geklickt hast. Die Übertragung findet dann dort statt.
- **Absturzberichte** bleiben lokal im Benutzerordner von Layr. Layr lädt sie nie hoch.
- **Löschen:** Layr speichert nichts außerhalb deines Geräts. Jedes Sprachmodell kannst du unter Einstellungen › Schreiben & Rechtschreibung › Diktieren entfernen. Mit dem Deinstallieren entfernst du die App. Deine PDF-Dateien bleiben unverändert.
- **Kontakt:** layrdev@outlook.de

**Hinweis zur Version von GitHub (nicht Microsoft Store):** Diese Version prüft bei Bedarf die öffentliche GitHub-API (api.github.com) auf eine neuere Versionsnummer. Dabei sieht GitHub deine IP-Adresse. Die Prüfung läuft beim Start, wenn die letzte Prüfung mehr als 6 Stunden zurückliegt, und ist standardmäßig eingeschaltet. Schlägt sie fehl, etwa ohne Verbindung, wird sie beim nächsten Start erneut versucht. Du kannst sie unter „Layr & Updates“ abschalten. Jede Prüfung fragt nur die API ab. `latest.yml` mit ihrer Signatur und die Installationsdatei lädt sie erst von github.com herunter, wenn du im Update-Hinweis auf „Jetzt installieren“ klickst oder „Updates selbst installieren“ eingeschaltet ist. Die Store-Version enthält diese Update-Prüfung nicht, und die Flatpak-Version ebenfalls nicht. Beim Deinstallieren bleiben in der GitHub-Version die Einstellungen erhalten.

## English

Layr is a desktop app for PDF files. Layr has no account, no telemetry and no ads. Layr sends no usage data.

- **On your device:** Opened PDFs, notes, settings, signatures, your own dictionary and the “Recently opened” list stay on your device.
- **Word files:** `.docx` files are read and edited only on your device. Saving always writes a copy to the place you choose; the file you opened stays unchanged. The content of a text box added with Layr is stored in the file as plain text in the picture's alternative text, also when the picture is cropped or covered in Word. Showing or editing one loads nothing from the network; links are handled as in Markdown files. Notes for Markdown and Word files are stored in the app on your device, not in the file.
- **Markdown drafts:** Markdown files are saved in place while “Auto-save” is on. Text that could not be saved (or with auto-save off) is kept as a draft in Layr's user folder on your device, together with the file path, so it can be restored. A draft is deleted once you save or discard it. If it could not be restored twice, Layr asks once whether to keep or delete it. **Uninstalling the GitHub version keeps drafts.** They are in the `md-drafts` folder: on Windows `%APPDATA%\Layr\md-drafts`, on Linux `~/.config/PDF-Werkbank/md-drafts`. You can delete them there.
- **Saved automatically:** New and merged documents are saved automatically by Layr (switch “Auto-save”, on by default) to the Documents folder or the last used folder. The name is free, and existing files are never replaced. Opened files are saved in their place. The switch turns this off.
- **Microphone:** Layr records only while you start dictation yourself. Speech recognition runs locally with sherpa-onnx. Audio and recognised text never leave the device.
- **Network access:** When you trigger it, Layr downloads files in two cases:
  1. Download the German dictionary: from registry.npmjs.org (about 1 MB).
  2. Download the speech model: from github.com, project fxwfcvwqny-source/Layr. You choose one of two models and agree to each one separately: Parakeet Ultra (about 490 MB) or OpenAI Whisper turbo (about 560 MB). Alternatively, use “Load model from file” to install the model package from your device, without network access. It is checked against the same checksums.

  The server sees your IP address and the identifier “Layr” as user agent. Every file is checked against a checksum (SHA-512 or SHA-256) before use.

  The Store and Flatpak versions connect to the internet only in these two cases. The GitHub version also checks for updates by itself and downloads them when you click “Install now” in the update notice or when “Install updates automatically” is on (on by default). Both can be switched off, see the note below.
- **Links in Markdown files:** Showing a Markdown file loads nothing from the network, not even images. Layr hands a link (https, http, mailto) to your browser or mail program only after you have seen the full address and clicked “Open”. The data is then transferred by that program.
- **Crash reports** stay local in Layr's user folder. Layr never uploads them.
- **Deletion:** Layr stores nothing outside your device. You can remove each speech model under Settings › Writing & Spelling › Dictation. Uninstalling removes the app. Your PDF files stay unchanged.
- **Contact:** layrdev@outlook.de

**Note on the GitHub version (not Microsoft Store):** This version checks the public GitHub API (api.github.com) for a newer version number. GitHub then sees your IP address. The check runs at startup when the last check was more than 6 hours ago, and is on by default. If the check fails, for example without a connection, it is retried at the next start. You can switch it off under “Layr & Updates”. Each check only queries the API. `latest.yml` with its signature and the installer file are downloaded from github.com only after you click “Install now” in the update notice, or when “Install updates automatically” is on. The Store version does not contain this update check, and neither does the Flatpak version. In the GitHub version, uninstalling keeps your settings.
