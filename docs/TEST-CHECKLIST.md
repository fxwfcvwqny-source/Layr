# Layr 3.12.0: Testliste für Windows und Linux

Installiere den Entwurf 3.12.0 (Windows: `Layr-Setup-3.12.0.exe`, Linux: `.deb`/AppImage). Haken setzen, bei Fehlern kurz notieren und, wenn möglich, einen Screenshot in Originalgröße anhängen.
Format je Zeile: Was tun, dann "→" was du sehen sollst. [Linux] / [Windows] = nur dort prüfen. Alle Schalter stehen im Menü Einstellungen (Zahnrad) bzw. unter "Design anpassen" / "Schreiben & Rechtschreibung".
Windows-Skalierung: vorab notieren (Einstellungen, Anzeige) und möglichst bei 100 %, 125 % und 150 % prüfen (Layr danach neu starten). Schwerpunkt dort: scharfe Symbole, Icons, Speicheranzeige, Zahlen unten, Objektleiste.

## 1. Installation und Update von 3.10.0
- [ ] Über eine vorhandene 3.10.0 installieren → Einstellungen (Design, Leiste, Tastenkürzel) wie vorher.
- [ ] Datei öffnen, die in 3.10.0 ungespeichert bearbeitet und nicht gespeichert wurde → Wiederherstellung bietet die Anmerkungen weiter an.
- [ ] Alte, in 3.10.0 gespeicherte PDF öffnen → sieht unverändert aus, Objekte bearbeitbar.
- [ ] [Windows] Fenster-, Taskleisten- und Exe-Symbol → transparenter Hintergrund, kein schwarzes Quadrat (Installer darf es haben).
- [ ] [Linux] Fenstersymbol unter GNOME/Wayland bleibt schwarz → bekannte Grenze.

## 2. Vorlagen und Symbole
- [ ] Vorlage (z. B. Organigramm) wählen, aufs Blatt klicken → sie erscheint dort, vorher folgt ihr eine Vorschau.
- [ ] Beim Klicken ziehen → Vorlage wird auf die Ziehgröße skaliert.
- [ ] Esc oder Rechtsklick vor dem Platzieren → Vorschau verschwindet, nichts wird gesetzt.
- [ ] Umschalt gedrückt platzieren → Vorlage bleibt bereit, mehrfach setzbar.
- [ ] [Linux] Vorlage platzieren und sofort anklicken → bleibt sichtbar, Zeiger bleibt sichtbar, Auswahl möglich.
- [ ] Platzierte Vorlage anklicken → ganze Vorlage ausgewählt; verschieben, skalieren, kopieren (Strg+C/V) → bleibt zusammen.
- [ ] Alt+Klick oder Doppelklick auf ein Teil → nur dieses Teil gewählt und bearbeitbar. [Linux] Alt kann vom Fenstermanager belegt sein.
- [ ] Symbolgruppe "Speicher & Backup": RAID 0/1/5/6/10, NAS, Backupserver, Band, Cloud-Backup, Snapshot, Replikation, externe Platte, SAN-Switch → alle sichtbar, RAID-Buchstaben gleich groß.
- [ ] Dunkles Design → dunkle Symbole bleiben sichtbar.
- [ ] «include» / «extend» ohne gewählte Linie klicken → Pfeilwerkzeug mit gestricheltem offenem Pfeil und Beschriftung; Esc bricht ab.
- [ ] «include» / «extend» mit gewählter Linie → Linie bekommt die Beschriftung.
- [ ] Symbolgruppe "Mathe & Logik": 12 Symbole (≥ ≤ ≠ ≈ ± × ÷ → ⇒ ∞ √ ∑) per Klick setzen, Größe ziehen, Linien andocken.
- [ ] RAID-Symbol setzen, Doppelklick → Stufe im Symbol bearbeiten; speichern, neu öffnen → Beschriftung bleibt.
- [ ] RAID-Zylinder: Doppelklick auf einen Zylinder → die Buchstaben darin bearbeiten; Doppelklick auf den Streifen → Beschriftung; speichern, neu öffnen → beides bleibt.
- [ ] Notizen: langer Aufgabentext (auch ohne Leerzeichen) bricht um und die Zeile wächst mit; auch nach Öffnen des Panels und nach Zusammenführen.
- [ ] Include/Extend-Knopf scharf geschaltet → deutlich gedrückt (Akzentfarbe); nach dem Pfeil oder Esc wieder normal.
- [ ] Vorlage setzen, schnell kopieren/einfügen und verschieben → nichts verschwindet.

## 3. Auswahlwerkzeug
- [ ] Umschalt+Klick auf mehrere Objekte, auch eine Vorlage → Gruppe zählt als ein Objekt; Statuszeile "N Objekte gewählt".
- [ ] Strg+G mit mehreren Objekten → gemeinsam verschiebbar (Benutzergruppe). Strg+Umschalt+G → wieder einzeln.
- [ ] Rechtsklick-Menü → Einträge Gruppieren / Gruppierung aufheben / Ausrichten / Reihenfolge vorhanden.
- [ ] Objekte ausrichten und gleichmäßig verteilen → Kanten exakt, angedockte Linien folgen, Strg+Z macht es in einem Schritt rückgängig.
- [ ] Objekt verschieben → Hilfslinien an Kanten und Mitten, Einrasten an den Seitenrändern; Alt kurz → keine Hilfslinien.
- [ ] Ecke skalieren → Hilfslinien auch hier.
- [ ] Schalter "Hilfslinien (beim Verschieben und Größe ändern)" (Standard AN) AUS → keine Linien, kein Einrasten.
- [ ] Drei Objekte nebeneinander (zwei mit Lücke), das dritte in ähnlichem Abstand heranziehen → rastet auf gleichen Abstand ein, rote Maßlinien mit "x,x mm" in beiden Lücken; auch senkrecht und beim Skalieren einer Ecke. Alt kurz bzw. Schalter AUS → kein Einrasten, keine Maßlinien. Im gespeicherten/gedruckten PDF sind keine Maßlinien.
- [ ] Waagerecht/Senkrecht verteilen → Hinweis "Abstände gleich: x,x mm". Seitenleiste Auswahl → Feld "Abstand (mm)" (ab 2 Objekten): Wert eingeben, Knopf waagerecht/senkrecht (oder Enter) → genau dieser Abstand, erstes Objekt bleibt, Strg+Z in einem Schritt.
- [ ] Feld "Abstand (mm)": "12,5" und "12.5" ergeben beide 12,5 mm (auch bei englischem System); sehr großer Wert → Hinweis "Passt nicht auf die Seite", nichts bewegt sich, kein Rückgängig-Schritt; negativ, leer oder Text → Feld rot markiert (aria-invalid) mit kurzem Hinweis.
- [ ] Objekt wählen → kleine Objektleiste darüber (Duplizieren, Löschen, Sperren, Farbe, Reihenfolge, Ausrichten); jeder Knopf wirkt.
- [ ] F6 → Fokus springt in die Objektleiste, Pfeile/Tab/Enter bedienen sie, Esc zurück.
- [ ] Schalter "Objektleiste am gewählten Objekt" (Standard AN) AUS → keine Leiste.
- [ ] Objekt gewählt, Dialog öffnen (z. B. Drucken) → Objektleiste nicht über dem Dialog.
- [ ] Alt auf einer Eckgriff-Skalierung → Größe ändert sich von der Mitte aus. [Linux] kann vom Fenstermanager abgefangen werden.
- [ ] Strg+] / Strg+[ → Objekt eine Ebene nach vorn/hinten; Strg+Umschalt+] / [ → ganz nach vorn/hinten.
- [ ] Deutsche Tastatur, Alternativen: Strg+Umschalt+Hoch/Runter (eine Ebene), Strg+Alt+Umschalt+Hoch/Runter (ganz) → gleiche Wirkung.
- [ ] Gruppe in der Reihenfolge verschieben → springt als Block. Speichern, neu öffnen → Reihenfolge bleibt.
- [ ] Tab / Umschalt+Tab mit Auswahlwerkzeug → nächstes/voriges Objekt der Seite, Gruppen als ein Halt, Ansage durch Screenreader.
- [ ] Esc nach Tab → normales Tab durch die Oberfläche wieder möglich.
- [ ] Schalter "Tab wechselt zwischen Objekten" (Standard AN) AUS → Tab läuft nur durch die Oberfläche.
- [ ] Doppelklick auf Gerät mit durchlaufender Linie → Gerät wird bearbeitet, nicht die Linie.
- [ ] Umschalt-/Strg-Klick auf ein Objekt in jedem Werkzeug (auch Stift, Linie, Symbol, Text) → Auswahl wird umgeschaltet, nichts wird gezeichnet; Umschalt+Ziehen zeichnet normal (Winkel 15°).
- [ ] Alt+Klick auf übereinanderliegende Objekte → wählt reihum das nächste.
- [ ] Linien-/Pfeilwerkzeug: auf eine vorhandene Linie ziehen → Linie wird verschoben (Zeiger "verschieben"); Alt+Ziehen zeichnet eine neue.
- [ ] Linie gewählt: Felder Länge (mm) und Winkel (0° = rechts, gegen den Uhrzeigersinn) ändern per Eingabe und Pfeiltasten, Rückgängig stellt zurück; bei angedockter Linie gesperrt.
- [ ] Bild gewählt → Zuschneiden-Knopf in der Objektleiste startet den Zuschnitt; bei anderen Objekten fehlt er.
- [ ] Farbe im Objekt-Menü setzen → die Objektleiste behält ihre Größe.
- [ ] Rechte Seitenleiste: Textformat (Fett, Kursiv, Unterstrichen, Hintergrund) ganz oben, schaltet an und wieder aus, Zustand sichtbar; Füllung neben der Farbe; Farbeimer-Symbol beim Textfeld-Hintergrund.

## 4. Text
- [ ] Wörter im Textfeld markieren, Fett/Kursiv/Unterstrichen/Hervorgehoben → nur die Wörter ändern sich; Mischzustand in den Knöpfen sichtbar.
- [ ] Strg+Z / Strg+Y im Textfeld → Formatierung wird mit dem Text zurückgesetzt/wiederholt.
- [ ] Sehr langer Text (viele tausend Zeichen) mit Formatierung → Tippen bleibt flüssig, Umbrüche springen nicht.
- [ ] Rechte Seitenleiste, Textabschnitt: Fett, Kursiv, Unterstrichen, Hintergrund → Knöpfe zeigen den Zustand, lassen sich auch AUSschalten, wirken auf die Auswahl.
- [ ] Neues Textfeld nach gesetztem Kursiv/Hintergrund → übernimmt beides.
- [ ] Schnellleiste im Textfeld, Farbeimer (Texthintergrund): Palette bleibt nach einem Klick offen, mehrere Farben nacheinander wählen (Auswahl färbt sofort, gewählte Farbe ist markiert); schließt bei Klick daneben/in den Text, Esc oder erneutem Klick auf den Eimer. Mit Tastatur: Enter auf Farbfeld, Fokus bleibt dort. Seitenleiste (Textformat) schließt weiter nach der Wahl.
- [ ] Schnellleiste, Texthintergrund-Palette bei Textfeld ganz oben/links (Leiste klappt unter das Feld): Palette ist komplett sichtbar (nicht oben abgeschnitten), auch bei 800 px Fensterbreite, 200 % Zoom und großer Schnellleiste; am linken/rechten Rand schiebt sie sich in den Sichtbereich. Eimer-Knopf in der Seitenleiste: Hover/Fokus/Offen folgt der runden Form (auch bei Ecken „Pille“). Beim Aufklappen (Bewegung an) nirgends abgeschnitten (Ecke, Schatten), Seitenleisten-Palette wächst weich und schiebt die Felder darunter mit, ohne Sprung beim Schließen; mit „Bewegung aus“ oder reduzierter Bewegung sofort.
- [ ] Tippen von `->` `<-` `<->` `=>` `...` `(c)` `(tm)` `+-` `!=` mit Leerzeichen → werden ersetzt; Rückschritt direkt danach bringt die Zeichen zurück.
- [ ] `--` zwischen Leerzeichen → Gedankenstrich. In URL, Optionen (`--help`) und Aufzählung → keine Ersetzung.
- [ ] Autokorrektur auch in Tabellenzellen, Beschriftungen und Notizen → funktioniert; in Notizen nach Rückschritt kein Rest-Auswahlbereich.
- [ ] In einem Textfeld " <=" und " >=" tippen → ≤ bzw. ≥; Rückschritt bringt die getippten Zeichen zurück; x<=y und a>=b ohne Leerzeichen davor bleiben unverändert.
- [ ] Einstellung "Autokorrektur für Zeichen (→, –, …)" (Standard: "Zeichen ersetzen") auf "Aus" → nichts wird ersetzt.
- [ ] Strg+Umschalt+K → Sonderzeichen-Auswahl (Aufzählungszeichen, Pfeile); Zeichen einfügen. Auch über den Knopf in der Schnellleiste.
- [ ] Tastenkürzel-Liste (auch ohne gewähltes Objekt) → "Sonderzeichen-Auswahl", Gruppieren und die Reihenfolge-Einträge sind dort, umbelegbar, Konflikte werden gemeldet.
- [ ] Lineal: drehen, Winkel im Feld eintippen, Umschalt rastet in 15° → Drehung um die Mitte.
- [ ] Tabelle mit viel Zellentext → Zeile wächst nach unten, Tabelle bleibt auf der Seite; Schriftgröße/Spalte ändern → passt neu.
- [ ] Großes Textfeld, viel tippen → Blatt wackelt nicht seitwärts. [Windows] besonders prüfen.
- [ ] Lange Notizen speichern, schließen, öffnen → nichts abgeschnitten.

## 5. Bilder
- [ ] Bild wählen, mittlerer Seitengriff ziehen → nur Breite oder Höhe ändert sich (verzerrt).
- [ ] Doppelklick auf einen Seitengriff → Seitenverhältnis wieder wie Original.
- [ ] Eckgriff → bleibt proportional; Umschalt/Alt wie in der Seitenleisten-Info beschrieben.
- [ ] Zuschneiden-Knopf, Doppelklick oder Umschalt+C → Zuschneidemodus; Rand ziehen, Maße in mm sichtbar.
- [ ] Zuschneidemodus per Tastatur: Tab wählt die Kante, Pfeile bewegen, Umschalt = 10 pt → Ansage.
- [ ] Zuschneiden speichern, neu öffnen → bleibt, Zuschnitt änderbar; einmaliger Hinweis, dass das ganze Bild in der Datei bleibt.
- [ ] Dokument wechseln im Zuschneidemodus → Modus endet, Abbruch macht nur den eigenen Schritt rückgängig.

## 6. Seiten und Navigation
- [ ] Seitenvorschau: "+" und Einfügeleisten zwischen den Miniaturen → neue Seite an der Stelle.
- [ ] Miniatur ziehen → Reihenfolge ändert sich; Lesezeichen-Warnung erscheint, wenn das Dokument welche hat (bekannte Grenze).
- [ ] Keine Verschiebe-Pfeile an den Miniaturen; Ziehen, Alt+Hoch/Runter und Rechtsklick-Menü verschieben Seiten.
- [ ] Topologie-Kacheln (Stern, Ring, Bus, Linie, Mesh, Teilvermascht, Baum, Erweiterter Stern) setzen wie in 3.9 ein einzelnes Symbol; keine Topologie-Vorlagen.
- [ ] Kopfmenüs Datei, Ansicht, Einstellungen: Abschnittsüberschriften, höchstens ca. 560 px hoch (sonst Scrollen), Pfeiltasten, Pos1/Ende, Esc gibt den Fokus an den Knopf zurück; jeder Eintrag hat ein eigenes Symbol.
- [ ] Viele Seiten: Miniaturen laden beim Scrollen, kein Ruckeln.
- [ ] Feld "Seite 3 / 12": Zahl tippen, Enter → Sprung; zu große Zahl wird begrenzt; Esc stellt zurück.
- [ ] Strg+Alt+G → Fokus im Seitenfeld, auch wenn es transparent war.
- [ ] Design "Seitenwahl": Unten schwebend (Standard) / In der Seitenvorschau / Aus → entsprechend; bei "Aus" nur Anzeige unten links.
- [ ] Zeichenwerkzeug oder bereitgehaltene Vorlage aktiv → schwebende Seitenwahl bleibt voll bedienbar (Klick, Ctrl+Alt+G), zeichnet/platziert nichts.
- [ ] Design "Position der Seitenwahl" Links (Standard) / Mitte / Rechts → nur bei "Unten schwebend"; auch in geteilter Ansicht; Objektleiste verdeckt sie nicht.
- [ ] Präsentation und schmale geteilte Ansicht → Seitenwahl ausgeblendet.
- [ ] Zwei PDFs zusammenführen (eine mit Layr-Textfeldern) → Textfelder bleiben bearbeitbar, Notizen und Aufgaben beider werden zusammengeführt.
- [ ] Zusammenführen mit ausgefülltem Formular → eingetragene Werte bleiben (ggf. mit Hinweis).

## 7. Einstellungen und Design
- [ ] Speicheranzeige oben links: gespeichert / ungespeichert (ROT) / speichert (Kreisel) / Fehler → Zustände unterscheidbar, auch in Hell, Dunkel, kontrastreich.
- [ ] Design "Speicheranzeige" Symbol (Standard) / Text → beide Varianten.
- [ ] Rechte Seitenleiste: Regler oder Schalter fokussieren/benutzen → Hinweis erscheint daneben, Seitenleiste springt nicht.
- [ ] Design "Tipps in der Seitenleiste" (Standard AN) AUS → keine Hinweise mehr.
- [ ] Seitenzahl, Zoom, Wertangaben im Panel, Zähler → Oberflächenschrift mit gleich breiten Ziffern, die "1" ist normal.
- [ ] Hell, Dunkel, kontrastreiche Farben → neue Schalter und Hinweise lesbar.
- [ ] Neustart → alle Schalter behalten ihren Zustand.

## 8. Tastenkürzel (Kurzübersicht)
- [ ] Strg+G / Strg+Umschalt+G → gruppieren / lösen.
- [ ] Strg+] / Strg+[ und mit Umschalt → Reihenfolge; Alternativen Strg+Umschalt+Hoch/Runter, Strg+Alt+Umschalt+Hoch/Runter.
- [ ] Nicht-lateinische Belegung (Russisch, Griechisch, Arabisch, Hebräisch): Buchstabenkürzel zählen nach der QWERTY-Position der Taste (`e.code` über `latKey`), z. B. Strg+Ы speichert wie Strg+S, auch im Textfeld-Editor, in der Präsentation (N, P, B, L, C, W) und bei Strg+F. Lateinische Belegungen (QWERTZ, AZERTY, Dvorak) zählen weiter nach dem Zeichen.
- [ ] Strg+Alt+G → Seitenfeld. Strg+Umschalt+K → Sonderzeichen.
- [ ] Umschalt+C → Zuschneiden (Bild gewählt). Tab / Umschalt+Tab → Objekte. F6 → Objektleiste. Strg+I → Kursiv.
- [ ] Einstellungen > Symbole anpassen: Gruppe abwählen → fehlt in der Symbol-Palette; bereits gesetzte Symbole davon bleiben sichtbar, auch nach Speichern/Wiederöffnen. "Alle zeigen" bringt alles zurück. Alles abwählen → Hinweis statt leerer Palette. Tastatur und Screenreader-Namen am Dialog prüfen.

## 9. Barrierefreiheit
- [ ] Alles mit der Tastatur erreichbar: Schalter, Objektleiste, Zuschneiden, Seitenwahl; sichtbarer Fokus.
- [ ] Screenreader/Live-Ansagen: Auswahlzahl, Tab-Halt, Zuschneidekante, bereitgehaltene Vorlage.
- [ ] Kontrast der neuen Elemente in Hell/Dunkel lesbar (mind. 4,5:1).

## 10. Regression
- [ ] PDF öffnen, zeichnen (Stift, Pfeil, Textfeld, Symbol), speichern, schließen, wieder öffnen → alles noch da, bearbeitbar.
- [ ] Zusammenführen und Exportieren (PDF, Bild) → Ergebnis öffnet, Anmerkungen vorhanden.
- [ ] Diktat: Mikrofon-Knopf, System fragt, Text erscheint im Textfeld.
- [ ] "Jetzt nach Updates suchen" → keine Fehlermeldung.
- [ ] Hell/Dunkel/System umschalten → kein Ruckeln, Schrift lesbar.
- [ ] Geteilte Ansicht → zwei Spalten, Mitscrollen.
- [ ] Zwei PDFs offen, "PDFs vergleichen" → Strg+Tab: Vergleich schließt, der andere Tab ist zu sehen; ebenso bei offenem Auswahldialog und wenn per Doppelklick im Dateimanager eine weitere PDF aufgeht.
- [ ] Rückgängig/Wiederholen über mehrere Schritte (Vorlage, Gruppe, Formatierung, Zuschnitt).

## 11. Korrekturen 3.10.1
- [ ] Datei ändern, "Speichern unter" mit neuem Namen → Tab und Dateiname zeigen den neuen Namen; nach Neustart bietet die Originaldatei keine Wiederherstellung dieser Änderungen an.
- [ ] Seiten herauslösen, "Mit Beschriftungen" aus, "Aus dieser Datei entfernen" an → Warnung nennt "Öffnen, Beschriftungen entfernen"; "Speichern" ändert die Datei nicht.
- [ ] Gruppe ziehen, einfügen, mit Pfeiltasten schieben, drehen → bleibt auswählbar und bearbeitbar.
- [ ] Vorschau öffnen und schließen → die Seitenwahl bleibt erhalten.
- [ ] Griff über die Gegenecke ziehen → Objekt spiegelt sich, Griffe wechseln mit.
- [ ] Symbol <=> setzen, Strg+Z → verschwindet in einem Schritt.

## 12. Korrekturen 3.10.2
- [ ] Diktat-Modell neu laden (Einrichten) → Download läuft durch; bereits installierte Modelle funktionieren weiter.
- [ ] PDF mit Inhaltsverzeichnis-Links: Seite löschen bzw. Schwärzen, Datei speichern und in einem anderen Programm öffnen → gelöschter Inhalt ist nicht mehr in der Datei enthalten.
- [ ] "Speichern unter" auf eine vorhandene Datei → Rückfrage erscheint (auch ohne ".pdf" am Namen); "Nein" lässt die Datei unverändert. Ziel ist die Datei eines anderen offenen Tabs → wird verweigert.
- [ ] ER-Symbol "Mehrwertiges Attribut" ganz klein ziehen oder skalieren → Zeichnen und Speichern funktionieren weiter.
- [ ] Datei mit Passwortschutz (AES-256) speichern und in einem anderen Programm öffnen → Datei lässt sich öffnen.

## 13. Korrekturen 3.10.3
- [ ] Kleine Fenster und hohe Windows-/Linux-Skalierung (z. B. 1024×600 bei 150 %, Fenster auf Mindestgröße ziehen): Alle Dialoge (Einstellungen, Design, Schreiben & Rechtschreibung, Tastenkürzel, Symbole anpassen, Neues Blatt, Rechner, Diagramm, Rack-Planer, Bilder zu PDF, Notizen) passen ins Fenster, scrollen innen, Titelzeile mit Schließen-Knopf und die Knopfreihe unten bleiben sichtbar, kein Querscroll, am Rand des Hintergrunds keine leere Scrollleiste. Bei 1440×900 sieht alles unverändert aus.

## 14. Korrekturen 3.10.3
- [ ] Linux unter Wayland-Sitzung starten (aus dem Menü und aus dem Terminal) → Layr öffnet sich.
- [ ] Linux mit `LAYR_WAYLAND=1` starten → Layr läuft nativ unter Wayland und öffnet sich.
- [ ] Fenster auf 1024×600 klein ziehen: Dialoge Neues Blatt, Diagramm, Signatur, Rechner und Bilder zu PDF bleiben im Fenster, Knöpfe bleiben erreichbar (Inhalt scrollt innen).

## 15. IT-Rechner
- [ ] IT-Rechner, Datenmengen: 9 mit Einheit TiB eingeben → erste Zeile "Eingabe 9 TiB", darunter Bit 79.164.837.199.872, Byte 9.895.604.649.984, TB 9,896, GiB 9.216, TiB 9.
- [ ] Im Feld Menge "9 TiB", "9TiB" oder "9tib" tippen (Einheit im Auswahlfeld egal) → gleiches Ergebnis; "9 xyz" → Fehlermeldung.
- [ ] "1.024" (deutsch) bzw. "1,024" (englisch) tippen → 1024; "1,5" → 1,5; Zahlen aus der Ergebnisliste lassen sich wieder eintippen.
- [ ] Sehr große Menge (z. B. 9 PiB) → zusätzlich Zeilen PB und PiB; Bit in Exponentenform lesbar (8,1065e+16).
- [ ] Enter in einem Feld des IT-Rechners (alle Reiter) und des Subnetzrechners → nichts wird aufs Blatt gelegt, Dialog bleibt offen; Strg+Enter oder "Als Tabelle aufs Blatt" legt die Tabelle (mit Eingabe-Zeile) aufs Blatt. Neben dem Knopf steht "Strg+Enter fügt ein".
- [ ] Zahlensysteme: 11111111 binär, 8 Bit, mit Vorzeichen → -1; im Rechenweg steht "1111 1111 → F F".

## 16. Netzplan und Gantt-Diagramm (3.11)
- [ ] Werkzeugliste → "Netzplan" und "Gantt-Diagramm" sind vorhanden; in der Suche findet "gantt", "balkenplan", "zeitplan", "projektplan", "meilenstein" das Gantt-Diagramm, "pert" oder "kritischer pfad" den Netzplan.
- [ ] Netzplan: "Beispiel laden" → Projektdauer und kritischer Pfad stehen im Ergebnis; "Aufs Blatt" setzt Knoten mit Pfeilen; Strg+Z entfernt alles in einem Schritt.
- [ ] Netzplan: falsche Eingaben (Zyklus, unbekannter Vorgänger, Dauer "abc") zeigen eine Fehlermeldung, rot markiertes Feld, "Aufs Blatt" ist gesperrt.
- [ ] Netzplan wählen → Knopf "Netzplan bearbeiten" (auch Rechtsklick) → Dauer ändern → "Übernehmen" → Plan wird an derselben Stelle ersetzt; Strg+Z stellt den alten Plan her. Gesperrter Plan: Hinweis statt Dialog.
- [ ] Netzplan: Tabelle aus Excel/CSV einfügen (Strg+V in der Tabelle) und "Als CSV kopieren" funktionieren.
- [ ] Gantt: "Beispiel laden" → "Aufs Blatt" → Balken mit Titel, Legende, Meilenstein-Raute, Fortschrittstext "50 %", gestrichelter freier Puffer, rote kritische Balken, Pfeile; alles auf dem Blatt (nichts am Rand abgeschnitten).
- [ ] Gantt: Zeiteinheit Tage/Wochen/Monate mit Startdatum → Achse zeigt Datum, Kalenderwoche bzw. Monat; "Heute" setzt den Stichtag, die orange Linie "Heute" erscheint.
- [ ] Gantt: Fehler (Start "x", Fortschritt 101, Stichtag "q") → Meldung, rotes Feld, Button gesperrt. Dezimalkomma (3,5) wird verstanden.
- [ ] Gantt: Hochformat-Seite mit breitem Diagramm (30 Tage) → Hinweis im Dialog; mehr als 25 Vorgänge → Hinweis.
- [ ] Gantt wählen → "Gantt bearbeiten" (Knopf und Rechtsklick) → Dialog ist gefüllt → ändern → "Übernehmen" ersetzt das Diagramm an gleicher Stelle, Strg+Z stellt es wieder her. Strg+D kopiert das Diagramm; Bearbeiten der Kopie ändert das Original nicht.
- [ ] Gantt speichern, Datei schließen, wieder öffnen → "Gantt bearbeiten" zeigt dieselben Zeilen.
- [ ] Netzplan wählen → Knopf "Als Gantt-Diagramm" → Dialog mit denselben Vorgängen (Puffer und kritisch an) → Balkenenden entsprechen FEZ des Netzplans, A-B-D-G-H (Beispiel) rot; der Netzplan bleibt unverändert. Im Gantt-Dialog "Aus Netzplan laden" mit mehreren Netzplänen zeigt eine Auswahl.
- [ ] Hell, Dunkel, Kontrast-/Forced-Colors und Englisch: beide Dialoge gut lesbar, Fokus sichtbar, Tab bleibt im Dialog, Esc schließt und gibt den Fokus zurück.
- [ ] Gantt-Balken sind in einer älteren Layr-Version nur Umrisse (bekannte Grenze).

## 17. Tab in eigenes Fenster (3.12)
- [ ] Zwei PDFs offen → Rechtsklick auf einen gespeicherten, unveränderten Tab → "In neuem Fenster öffnen": Tab verschwindet, neues Fenster zeigt dieselbe Datei. Bei ungespeicherten Änderungen und bei neuem Blatt ist der Punkt grau mit "Bitte zuerst speichern."; bei nur einem Tab fehlt er.
- [ ] Dasselbe mit einem Markdown- und einem Word-Tab → Tab verschwindet erst, wenn das neue Fenster die Datei zeigt. Ungespeicherte oder wiederhergestellte Texte bleiben mit "Bitte zuerst speichern.". Bekannte Grenze: Der Rückgängig-Verlauf eines Markdown-Tabs geht beim Verschieben verloren.
- [ ] Tab aus der Leiste seitlich, nach unten und nach oben über die Titelleiste aus dem Fenster ziehen → am Tab steht "In neuem Fenster öffnen", beim Loslassen erscheint das neue Fenster am Mauszeiger, so groß wie das alte. Knapp am Rand (innerhalb) dockt der Tab weiter links/rechts an, in der Leiste wird sortiert.
- [ ] Beim Ziehen Esc drücken → nichts passiert. Einziger Tab (Markdown) hinausgezogen → Hinweis, kein neues Fenster. Ungespeicherter Tab → "Bitte zuerst speichern.".
- [ ] [Windows] Dasselbe aus einem maximierten Fenster (nach oben über die Titelleiste) → neues Fenster ist nicht maximiert und ganz sichtbar, auch über der Taskleiste.
- [ ] [Windows] Zweiter Monitor (auch links vom Hauptmonitor und mit anderer Skalierung, z. B. 100 % und 150 %) → das Fenster erscheint dort am Zeiger, richtige Größe, ganz im sichtbaren Bereich.
- [ ] [Linux, Wayland] Tab über den Desktop und über ein anderes Programm hinausziehen → neues Fenster geht auf; Position notieren (Wayland gibt sie evtl. nicht her).
- [ ] Zwei oder mehr Fenster offen → Rechtsklick auf einen gespeicherten Tab → unter "In anderes Fenster verschieben" steht jedes andere Fenster mit dem Namen seiner vorderen Datei; die Wahl verschiebt PDF-, Markdown- und Word-Tabs dorthin. Ungespeicherte Tabs sind grau mit "Bitte zuerst speichern.".
- [ ] Fenster nebeneinander → Tab auf die Tab-Leiste des anderen Fensters ziehen: dort erscheint hervorgehoben "In dieses Fenster verschieben", beim Loslassen wandert der Tab hinüber. Neben der Leiste (auch über dem anderen Fenster) losgelassen entsteht wie bisher ein neues Fenster.
- [ ] Dabei Esc drücken → die Hervorhebung im anderen Fenster verschwindet, nichts passiert. Ungespeicherter Tab → keine Hervorhebung, "Bitte zuerst speichern.".
- [ ] Einziger Tab eines Fensters auf die Leiste eines anderen ziehen → er wandert, das leere Fenster schließt sich. Daneben losgelassen → Hinweis, der Tab bleibt.
- [ ] Drei Fenster, zwei davon übereinander → der Tab geht in das zuletzt benutzte. Über dem eigenen Fenster wird nichts hervorgehoben. Ein minimiertes Fenster nimmt nichts an. Bekannte Grenze: Liegt ein anderes Programm über der Tab-Leiste, erkennt Layr das nicht.
- [ ] [Windows] Dasselbe mit zwei Monitoren (auch links vom Hauptmonitor und mit anderer Skalierung) → Hervorhebung und Ziel stimmen mit dem Mauszeiger überein.
- [ ] [Linux] Mit natürlichem Wayland (`LAYR_WAYLAND=1`) gibt es das Ziehen auf eine andere Leiste nicht: es entsteht ein neues Fenster, das Menü funktioniert.
- [ ] Eine Datei, die in Fenster 1 offen ist, in Fenster 2 öffnen (Öffnen, "Zuletzt geöffnet") → "Diese Datei ist schon geöffnet", Fenster 1 kommt nach vorn. "Speichern unter", Export und Umbenennen auf diese Datei werden abgelehnt.
- [ ] Datei doppelklicken, während zwei Fenster offen sind → sie landet im Fenster, das sie schon offen hat, sonst im zuletzt benutzten.
- [ ] Jedes Fenster fragt beim Schließen nur nach seinen eigenen Änderungen; "Abbrechen" lässt alle Fenster offen; das letzte Fenster beendet Layr.
- [ ] "Automatisch speichern" in einem Fenster umschalten → der Schalter im anderen folgt.
- [ ] Update "Neu starten" bzw. Terminal-Installation mit zwei Fenstern → Meldung "Bitte zuerst alle anderen Layr-Fenster schließen"; mit einem Fenster wie bisher.
- [ ] Diktat in Fenster 1 läuft, in Fenster 2 "Sprachmodell entfernen" → wird abgelehnt. Fenster während "Modell aus Datei laden" schließen → Import bricht ab, erneuter Versuch geht.
- [ ] Whisper-Sprachen: nur bei Whisper sichtbar. Nur Türkisch angekreuzt, türkisch sprechen → türkischer Text, keine englische Übersetzung. Deutsch und Türkisch angekreuzt, abwechselnd sprechen (mit Pausen) → jeder Teil in seiner Sprache. Wahl gilt ohne Neustart, auch im zweiten Fenster, und bleibt nach dem Neustart.
- [ ] Sprachmodell: Einstellungen → Diktieren zeigt Parakeet Ultra (Standard) und Whisper, Parakeet v3 nur, wenn es installiert ist; ein installiertes Modell lässt sich wählen (während eines Diktats oder einer Einrichtung abgelehnt), das andere Fenster zeigt die neue Wahl. Ein vor 3.12 installiertes Parakeet v3 diktiert ohne neuen Download weiter und bietet "Zu Parakeet Ultra wechseln" nur an. Nach dem Wechsel liegt v3 noch auf dem Rechner und lässt sich mit "Parakeet v3 entfernen" löschen.
- [ ] Absturz einer Seite (falls beobachtet) lädt nur dieses Fenster neu.
- [ ] [Windows] Zweites Fenster: Symbol in der Taskleiste, F11, Fenster nach vorn holen.

## 18. Sicheres Speichern, Markdown und Word (3.12)
- [ ] PDF in Layr öffnen, dieselbe Datei in einem anderen Programm ändern und speichern, danach in Layr etwas zeichnen → automatisches Speichern überschreibt sie nicht, Anzeige "Extern geändert"; "Speichern" fragt (Überschreiben / Speichern unter / Abbrechen), "Abbrechen" lässt die Datei unverändert.
- [ ] Dasselbe mit einer .md-Datei → Hinweis "wurde außerhalb von Layr geändert", kein automatisches Speichern; "Speichern" fragt vor dem Überschreiben.
- [ ] Dasselbe mit einer PDF, deren Tab vorher in ein eigenes Fenster verschoben wurde → gleiches Verhalten im neuen Fenster.
- [ ] Datei sperren (Windows: in einem Programm öffnen, das sie sperrt; Linux: Ordner ohne Schreibrecht), in Layr ändern → Meldung, dass das automatische Speichern fehlgeschlagen ist, Änderungen bleiben. Sperre aufheben → Layr speichert von selbst (neuer Versuch nach 5 s, 15 s, 1 min, dann alle 5 min). Mit PDF und .md prüfen.
- [ ] "Automatisch speichern" aus, .md ändern, 5 s warten, Layr hart beenden (Task-Manager bzw. `kill -9`), neu starten → Tab kommt mit dem Text zurück, Hinweis "wiederhergestellt", Datei unverändert. "Verwerfen" zeigt den gespeicherten Stand, "Rückgängig" holt den Text zurück; nach "Speichern" ist der Hinweis weg.
- [ ] "Automatisch speichern" aus, eine PDF ohne Layr-Daten beschriften, nicht speichern, Layr hart beenden, Datei neu öffnen → Beschriftungen sind wieder da und der Tab gilt als nicht gespeichert (Punkt am Tab, Frage beim Schließen). Dasselbe mit "Automatisch speichern" vor dem erneuten Öffnen an → die Datei bleibt unverändert, bis du etwas änderst oder speicherst; Strg+Z entfernt die Beschriftungen.
- [ ] Dasselbe, aber Tab bzw. Fenster mit "Nicht speichern" schließen und die Datei mit "Automatisch speichern" an neu öffnen → keine Beschriftungen, Datei unverändert. Bei "Abbrechen" und danach hartem Beenden sind sie wieder da.
- [ ] .docx öffnen → Text, Überschriften, Listen, Tabellen und Bilder lesbar, auf A4-Seiten, kein Speichern-Knopf vor dem ersten "Bearbeiten"; "Bearbeiten" → tippen → "Kopie speichern" schreibt eine neue Datei, die geöffnete bleibt unverändert. Ein Brief mit Textfeldern oder Spalten: Blöcke stehen nebeneinander.
- [ ] Einen Brief und einen Lebenslauf als .docx öffnen → weißes Blatt in Seitengröße mit Rändern, Datum rechts bzw. Überschrift mittig wie in Word, Leerzeilen und Einzüge erhalten, Tabelle ohne Rahmen ohne Gitter, Strich-Listen mit Strich, Text aus Textfeldern ist lesbar, nach einem manuellen Seitenumbruch beginnt ein neues Blatt. Auch in der rechten Spalte, mit Zoom, Nachtmodus und bei 420 px Breite. Bekannte Grenzen des einfachen Lesers (rechte Spalte, Notfall): Textfelder und Rahmen stehen untereinander statt an ihrem Platz, keine Tabulatorpositionen, Spalten, Kopf- und Fußzeilen, Schriftarten und -größen.
- [ ] Menü Datei → nur noch ein Eintrag "Öffnen"; er und Strg+O zeigen im selben Dialog .pdf, .md und .docx, jede Datei geht im passenden Tab auf. Auch aus einem Markdown- oder Word-Tab heraus.
- [ ] "+" in der Tab-Leiste → kleines Menü "Öffnen" / "Neues Blatt" (auch mit Pfeiltasten, Esc schließt). "Neues Blatt" → leere PDF in einem neuen Tab. Dasselbe aus einem Markdown- und einem Word-Tab, dort auch über Datei → Neues Blatt und Strg+Alt+N.
- [ ] Design anpassen → "Blatt auf dem Bildschirm": Weiß, Papier, Grau, Mint, Nacht → eine .md (Lesen, Bearbeiten, rechte Spalte) hat dieselbe Farbe, auch bei dunklem Layr. "Markdown-Seite: Immer dunkel" → dunkel bei jeder Blattfarbe. Word bleibt weiß. Nach dem Update ist "Wie das Blatt" gewählt.
- [ ] .md ändern → der Speicherstand steht oben neben dem Dateinamen, genau wie bei einer PDF (Symbol oder Text je nach "Speicheranzeige"); beim Wechsel zwischen PDF-, Markdown- und Word-Tab stimmt er für den vorderen Tab. Word zeigt dort nur nach einer Änderung "Nicht gespeichert".
- [ ] .md im Vordergrund → "Speichern" steht oben rechts an derselben Stelle wie bei einer PDF, daneben "Speichern unter"; in der Leiste darunter nur noch "Lesen" / "Bearbeiten". Beide Knöpfe, Strg+S und Strg+Umschalt+S speichern die .md. Auch bei 420 px Fensterbreite erreichbar; bei Word fehlen beide (nach "Bearbeiten" steht dort "Kopie speichern").
- [ ] Eine mit Layr gespeicherte PDF öffnen → keine Meldung "Beschriftungen sind wieder bearbeitbar", die Beschriftungen sind trotzdem bearbeitbar.
- [ ] Design anpassen → Meldungen → "Hinweise anzeigen" Aus → keine Tipps und Bestätigungen mehr (z. B. "Kopiert.", "Gruppiert"); "Gespeichert in …", Fehler und Warnungen erscheinen weiter.
- [ ] Zwei .md-Dateien mit Aufgaben (`- [ ]`) nebeneinander: rechts ein Kästchen anklicken → nur der rechte Tab wird geändert (Punkt am Tab bzw. automatisch gespeichert), links bleibt gleich. Strg+Z und Strg+S direkt danach wirken auf die rechte Datei. Dasselbe mit einer PDF links; danach links in der PDF zeichnen → Strg+Z und Strg+S wirken wieder auf die PDF.
- [ ] Strg+F in Markdown (Lesen und Bearbeiten) und Word → Suchleiste mit Trefferzahl, Enter / Umschalt+Enter springt, Esc schließt; beim Tabwechsel geht sie zu. In einer PDF öffnet Strg+F weiter die PDF-Suche.
- [ ] Strg+Plus / Strg+Minus / Strg+0 in Markdown und Word → Text größer, kleiner, 100 %; in einer PDF ändert sich weiter der Seitenzoom.
- [ ] [Windows] Vor der Installation notieren, womit .md und .docx per Doppelklick aufgehen. Layr installieren → beide gehen weiter mit demselben Programm auf (.docx mit Word). War für .md nichts festgelegt, notieren, was der Doppelklick macht.
- [ ] [Windows] Rechtsklick auf eine .md, eine .markdown und eine .docx → "Öffnen mit" zeigt Layr (ggf. unter "Andere App auswählen"). Einmal bei geschlossenem und einmal bei laufendem Layr öffnen → die Datei steht im Vordergrund, .docx auf Seiten. Auch mit Leerzeichen und Umlauten im Dateinamen.
- [ ] [Windows] "Öffnen mit" → "Andere App auswählen" → Layr → "Immer" für .md und .docx → Doppelklick öffnet Layr, die Dateien haben das Layr-Symbol. Danach Layr noch einmal darüber installieren → die Wahl bleibt.
- [ ] [Windows] Eine .doc über "Öffnen mit" → "App auf dem PC auswählen" mit Layr.exe öffnen → Meldung, dass Layr nur .docx liest.
- [ ] [Windows] Layr deinstallieren → "Öffnen mit" zeigt Layr bei .md, .markdown und .docx nicht mehr, .docx geht wieder mit Word auf (oder Windows fragt). In `regedit` gibt es unter `HKEY_CURRENT_USER\Software\Classes` weder `Layr.Markdown` noch `Layr.Docx`.
- [ ] [Windows, Store-Version] "Öffnen mit" zeigt Layr PDF bei .md, .markdown und .docx, das Standardprogramm bleibt.
- [ ] [Linux] .deb installieren, .md und .docx im Dateimanager über "Öffnen mit" → Layr wird angeboten und öffnet die Datei, auch wenn Layr schon läuft. Auch mehrere Dateien markieren und zusammen öffnen → jede bekommt ihren Tab.

## 19. Symbole, Leisten-Griffe, Notizen und Word (3.12)
- [ ] [Windows] Layr als Standard für .pdf, .md und .docx wählen → die Dateien zeigen das Layr-Symbol mit dem Schild PDF, MD bzw. DOCX, auch in kleiner Ansicht.
- [ ] PDF offen: die Griffe am Rand der Seitenvorschau und der Seitenleiste anklicken → Leiste klappt ein und wieder aus, der Zustand bleibt nach dem Neustart. Notizen (N) offen → auch dort ein Griff zum Einklappen. Auch bei schmalem Fenster (420 px).
- [ ] .md und .docx: Notiz und Aufgabe über den Griff rechts oder N anlegen → Anzeige "In Layr gespeichert", die Datei bleibt unverändert. Zweite Datei hat eigene Notizen; nach Neustart sind sie noch da; bei "Speichern unter" (.md, neues Word-Dokument) gehen sie mit.
- [ ] .docx bearbeiten → "Kopie speichern" → neue Datei, das Original bleibt unverändert; das Original als Ziel wird abgelehnt.
- [ ] "+" bzw. Datei → "Neues Word-Dokument" → leeres A4-Blatt, tippen, "Speichern unter" → Datei lässt sich in Word öffnen.
- [ ] "Neues Word-Dokument", nur eine Notiz oder Aufgabe anlegen, nichts tippen → Tab gilt als ungespeichert; "×" und Beenden fragen nach; nach einem Absturz sind Dokument und Notiz wieder da.
- [ ] .docx ändern, 5 s warten, Layr hart beenden, neu starten → Tab kommt mit dem Text zurück und gilt als nicht gespeichert. Ebenso, wenn man ohne Pause mindestens 15 s weitertippt und dabei hart beendet. Dasselbe, aber die Originaldatei vor dem Neustart ändern bzw. löschen → Hinweis, dass sie geändert wurde bzw. fehlt.
- [ ] Ungespeicherten Word-Tab mit "×" (zweimal) oder beim Beenden mit "Nicht speichern" verwerfen → nach dem Neustart kommt nichts zurück.
- [ ] Word-Dokument mit Hoch- und Querformat → "Als PDF exportieren" → gleiche Seitenzahl und -größen wie am Bildschirm; Web- und Mail-Links funktionieren, andere Links sind nicht klickbar.

## 20. Word: Textrahmen (3.13)
- [ ] Brief mit Anschrift- und Infoblock in Textrahmen (.docx) öffnen → Betreff und Text laufen um die Blöcke herum, nicht darunter (Lesen und Bearbeiten); in den Betreff klicken und tippen, Enter drücken → bleibt so. "Als PDF exportieren" sieht gleich aus; "Kopie speichern" und in Word öffnen → Rahmen und Text unverändert an ihrem Platz.
- [ ] Mehrseitiger Brief mit Textrahmen auf Seite 1 → nichts unter den Rahmen, auf keiner Seite eine abgeschnittene Zeile (Lesen, Bearbeiten, PDF).
- [ ] Word, "Bearbeiten" → Stift-Knopf in der Leiste, Farbe und Stärke wählen, auf eine Seite zeichnen (Maus und Stift) → Strich bleibt genau dort, Strg+Z nimmt ihn zurück. Stift-Knopf aus → Klick auf die Zeichnung setzt den Cursor in den Text darunter. "Kopie speichern" und in Word öffnen → Zeichnung steht an derselben Stelle über dem Text und wandert mit ihrem Absatz; "Als PDF exportieren" und "Lesen" zeigen sie auch.
- [ ] Word, Stift: mehrere Striche schnell hintereinander → sofort sichtbar, Seiten bauen erst nach einer kurzen Pause einmal neu auf; direkt nach einem Strich speichern, als PDF exportieren, auf "Lesen" oder einen anderen Tab wechseln → der Strich ist überall dabei. Während eines Strichs tippen → Text bleibt.
- [ ] Word mit Zeichnung: oberhalb des Absatzes mit der Zeichnung ein paar Zeilen mit Enter einfügen und weitertippen → kurz nach der letzten Eingabe rückt die Zeichnung zu ihrem Absatz; Cursor, Markierung und Bildschirmausschnitt bleiben, kein getippter Text fehlt. Mit Eingabemethode (z. B. Akzent-Tasten, Emoji-Fenster) während der Eingabe nichts verschluckt.
- [ ] Word mit Zeichnung: Auswahl-Knopf (Zeiger) neben dem Stift → Zeichnung anklicken (Rahmen mit vier Ecken), ziehen (auch auf eine andere Seite), an einer Ecke größer und kleiner ziehen, mit Entf, Rücktaste und Papierkorb-Knopf löschen, Esc hebt die Auswahl auf; jeder Schritt mit Strg+Z zurück; bei ausgewählter Zeichnung wird nie Text gelöscht. Bilder, die schon im Dokument waren, lassen sich so nicht auswählen. Speichern, neu öffnen → Zeichnung lässt sich wieder auswählen; in Word prüfen: Lage und Größe stimmen.
- [ ] Word, Stift: während der Stift noch aufliegt, speichern (Strg+S), den Tab oder das Fenster schließen → der Strich ist dabei bzw. der Tab gilt als nicht gespeichert, nichts geht still verloren. Dokument, in dem jeder Absatz mit einem Feld beginnt (z. B. Datum): Strich, dann speichern → einmal Meldung "Zeichnung konnte nicht eingefügt werden" und kein Speichern, beim zweiten Mal wird ohne den Strich gespeichert.
- [ ] Word, Zeichnen: neben dem Stift Linie, Pfeil, Rechteck, Ellipse wählen und ziehen (Farbe und Stärke wie beim Stift) → Vorschau beim Ziehen, Umschalt rastet in 15° bzw. gibt Quadrat/Kreis, ein Klick ohne Ziehen erzeugt nichts. Formen lassen sich auswählen, verschieben, in der Größe ändern, löschen und mit Strg+Z zurücknehmen; nach "Kopie speichern" in Word, in der Leseansicht und im PDF-Export sichtbar.
- [ ] Word, Textfeld: neben den Formen "Text" wählen, auf die Seite klicken, mehrere Zeilen tippen (auch Anführungszeichen, <, &, Emoji), Farbe und Größe ändern → Strg+Eingabe oder Klick daneben übernimmt, Esc verwirft, ein leeres Feld erzeugt nichts. Mit dem Auswahl-Werkzeug Doppelklick → Text wieder bearbeitbar, auch nach "Kopie speichern" und erneutem Öffnen. Mit offenem Feld speichern, Tab wechseln, Tab oder Fenster schließen → der Text ist dabei. In Word steht das Textfeld als Bild an derselben Stelle (als Alternativtext: der Quelltext mit Kennung).

## Bekannte Grenzen (bitte nicht melden)
- Word-Zeichnungen: Beim Tippen wandert eine Zeichnung erst in einer Tipp-Pause mit (bei großen Dokumenten nach einer längeren).
- Word-Zeichnungen: Wird eine Zeichnung an einen anderen Absatz gezogen, gehen in Word vorgenommene Änderungen an ihr (Zuschnitt, Drehung, Rahmen, Textumbruch) verloren.
- Word-Textfelder: Sie sind Bilder, in Word lässt sich ihr Text nicht bearbeiten. Ein noch offenes Textfeld steht erst nach dem Übernehmen im Absturz-Entwurf.
- Word-Textrahmen ab Seite 2 auf einer vollen Seite: Der Text kann darunter laufen.
- Word bearbeiten: Die Seiten werden beim Tippen nicht neu umbrochen; auf einer vollen Seite verschwinden die letzten Zeilen unten, bis die Seiten neu aufgebaut werden (z. B. beim Wechsel in die Leseansicht).
- Gedrehter Text hat achsenparallele Hervorhebung; Texthintergrund und Wortformatierung fehlen bei gestapeltem Text.
- Zuschneiden blendet nur aus, das ganze Bild bleibt in der Datei (Schwärzen entfernt endgültig).
- Lesezeichen gehen beim Neuaufbau und Umsortieren der Seiten verloren (Warnung erscheint).
- Textebene fehlt in geteilter Ansicht und Präsentation.
- Alt+Klick/Alt+Ziehen kann unter KDE/Xfce vom Fenstermanager belegt sein.
- Mit "Nachtmodus" wird die Blattfarbe "Weiß" dunkel gezeigt.
- Nachtmodus an/aus mit Hell/Dunkel und Blattfarbe Weiß/Grau/Nacht prüfen → Nacht an setzt das Design auf Dunkel und zeigt Seiten dunkel (Blattfarbe Nacht bleibt dunkel, nicht weiß); Nacht aus stellt den vorherigen Grundmodus wieder her; Grundmodus Hell bei Nacht an schaltet Nacht aus; Dunkel allein macht Seiten nicht dunkel; Speichern/Drucken bleiben hell.
- Nachtmodus-Migration prüfen: alte Einstellung (Nacht an, Design Hell) starten → Design Dunkel, Seiten dunkel; Nacht aus → wieder Hell. Mit Design Dunkel und Nacht an startet, Nacht aus → bleibt Dunkel.
- Neue Speicher-&-Backup-Symbole fehlen in älteren Versionen und gehen verloren, wenn die Datei dort erneut gespeichert wird.
- Ältere Layr-Versionen ignorieren Wortformatierung, Zuschnitt und Gruppen; Teile einer Vorlage, die in älteren Versionen dupliziert wurden, bilden in 3.10 mit dem Original eine Gruppe.
- [Linux] Fenstersymbol unter GNOME/Wayland bleibt schwarz.
- Word: Beim Bearbeiten können Zeilen einer vollen Seite verdeckt sein, bis man in die Leseansicht wechselt; PDF-Export und gespeicherte Datei sind vollständig.

## Meldung an mich
Pro Fehler: Punkt aus der Liste, was du gesehen hast, Screenshot, Betriebssystem, Windows-Skalierung.
