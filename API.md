# DiafaneAI – Server-Schnittstelle (Entwurf v1)

Browser-Erweiterung (Chrome/Edge) und Word-Add-in sprechen mit demselben Server.
Alle Aufrufe: JSON über HTTPS, Header `Authorization: Bearer <Schlüssel>`.

## GET /v1/health
Antwort: `{ "ok": true, "name": "DiafaneAI Pilot" }`

## POST /v1/captures   (Browser-Erweiterung → Server)
Meldet eine KI-Antwort oder einen Kopiervorgang.
```json
{
  "user": "Max Mustermann",
  "label": "ai",                 // "ai" | "web"
  "platform": "ChatGPT",         // KI-Tool oder Website-Name
  "host": "chatgpt.com",
  "title": "Reinigungsvalidierung",
  "url": "https://chatgpt.com/c/...",
  "prompt": "Schreib eine Zusammenfassung ...",   // optional
  "text": "Die Reinigungsvalidierung ...",        // optional (Datenschutz-Modus: weglassen)
  "fingerprint": ["3fa1c2...", "9b07e4..."]       // gehashte 4-Wort-Gruppen (SHA-256, 16 Zeichen)
}
```
Antwort: `{ "id": "..." }`

## POST /v1/match   (Word-Add-in → Server)
Fragt, ob eingefügter Text zu einer Erfassung desselben Benutzers passt.
```json
{ "user": "Max Mustermann", "fingerprint": ["3fa1c2...", "..."], "sinceHours": 24 }
```
Antwort:
```json
{
  "score": 0.94,                 // Anteil der Fingerabdrücke, die in der besten Erfassung vorkommen
  "source": { "label": "ai", "platform": "ChatGPT", "host": "chatgpt.com", "title": "...",
              "url": "...", "prompt": "...", "text": "...", "capturedAt": "2026-12-03T09:12:00Z" }
}
```
Kein Treffer: `{ "score": 0, "source": null }`

Abgleich: `score = |F_eingefügt ∩ F_erfassung| / |F_eingefügt|`, beste Erfassung gewinnt.
Fingerabdruck: Text normalisieren (Kleinbuchstaben, nur Buchstaben/Ziffern, Leerzeichen),
in überlappende 4-Wort-Gruppen zerlegen, je SHA-256, erste 16 Hex-Zeichen.
(Implementierung: `lib/match.js` und `fingerprint()` in `lib/provider.js`.)

## POST /v1/events   (Word-Add-in → Server)
Spiegelt jeden Audit-Trail-Eintrag zentral (zusätzlich zur Speicherung im Dokument).
```json
{ "user": "...", "document": { "id": "...", "name": "Deviation_041.docx" },
  "event": { "type": "paste", "origin": "ai", "ts": "...", "hash": "...", "prevHash": "...", "...": "..." } }
```

## Später
- Login über Microsoft (Entra ID) statt `user`-Feld
- Rollen (Autor, Reviewer, Approver), elektronische Signatur
- QA-/Inspektionsansicht und Management-Dashboard auf Basis von /v1/events
