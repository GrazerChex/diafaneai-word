# DiafaneAI – Word-Add-in (MVP 0.1)

Seitenpanel direkt in Word (Mac, Windows, Word Online). Zeigt pro Wort, ob Text von KI,
einer Website, einem Menschen stammt oder schon vorher im Dokument war, und dokumentiert
die menschliche Freigabe. Der Audit Trail wird **im Word-Dokument selbst** gespeichert.

## Wie es funktioniert
- Das Panel liest alle 1,5 Sekunden den Dokumenttext.
- Kommt viel Text auf einmal dazu (ab 25 Zeichen), gilt er als **eingefügt** und wird mit den
  erfassten Quellen abgeglichen. Kleinere Änderungen zählen als **selbst getippt**.
- Text, der beim ersten Öffnen schon da war, ist **„Bereits vorhanden“** (grau).
- **Demo-Modus:** Ohne Server erfasst du Quellen im Panel selbst („Demo: KI- oder Web-Quelle
  erfassen“). Das simuliert die Browser-Erweiterung.
- **Server-Modus:** Unter „Einstellungen“ die Server-Adresse eintragen. Dann kommen die Quellen
  aus der Chrome/Edge-Erweiterung (Schnittstelle: `API.md`).
- „Im Dokument markieren“ färbt KI-/Website-Text in Word ein.

## Installation (einmalig)

### Schritt 1: Dateien ins Internet stellen (Office verlangt HTTPS)
Am einfachsten gratis mit **GitHub Pages**:
1. Auf github.com ein Konto erstellen (falls nicht vorhanden).
2. Neues Repository **`diafaneai-word`** anlegen (Public).
3. „Add file → Upload files“ und **alle Dateien und Ordner** aus diesem Ordner hochladen
   (ausser `manifest.template.xml`), „Commit changes“.
4. Settings → Pages → Branch `main` / Ordner `/ (root)` → Save.
5. Nach 1–2 Minuten ist das Add-in unter `https://DEINNAME.github.io/diafaneai-word/taskpane.html` erreichbar.

**Dann Claude die Adresse schicken** → du bekommst die fertige Datei `manifest.xml`.

### Schritt 2a: In Word für Mac laden
1. Im Finder **Cmd+Shift+G** und eingeben:
   `~/Library/Containers/com.microsoft.Word/Data/Documents/wef`
   (Falls der Ordner `wef` fehlt: im Ordner `Documents` neu anlegen.)
2. `manifest.xml` dort hineinkopieren.
3. Word komplett beenden und neu starten, ein Dokument öffnen.
4. **Start → Add-ins** (bzw. Einfügen → Add-ins → Meine Add-ins) → **DiafaneAI** wählen.
   Im Menüband Start erscheint die Schaltfläche **KI-Audit-Trail**.

### Schritt 2b: In Word Online laden
1. Dokument in Word Online öffnen.
2. **Start → Add-ins → Weitere Add-ins → Meine Add-ins → „Mein Add-in hochladen“**.
3. `manifest.xml` auswählen → Hochladen.

## Testablauf (Demo-Modus)
1. Panel öffnen, Namen eingeben.
2. „Demo: KI- oder Web-Quelle erfassen“ öffnen, z.B. ChatGPT wählen, einen Text hineinkopieren
   (z.B. eine echte ChatGPT-Antwort), „Als Quelle erfassen“.
3. Denselben Text ins Dokument einfügen, etwas ändern, etwas selbst tippen.
4. Im Panel: Herkunft pro Wort, Wort antippen → Quelle und Kontext. „Im Dokument markieren“.
5. „Dokument freigeben“. Dokument speichern, schliessen, wieder öffnen → Audit Trail ist noch da.

## Grenzen (MVP)
- Das Panel muss **offen** sein, damit erfasst wird. Für erfasste Dokumente öffnet es sich
  beim nächsten Öffnen automatisch.
- Änderungen, die passieren, während das Panel geschlossen ist, werden nicht einzeln erfasst.
- Einfügen wird über die Menge neuen Texts erkannt (Word meldet Einfügen nicht direkt).
- „Markierung entfernen“ löscht alle Hervorhebungen im Dokument, auch eigene.
- Copilot in Word wird erst mit Server und Microsoft-365-Firmenkonto erkannt.
