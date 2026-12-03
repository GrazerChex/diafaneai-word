// Gemeinsame Darstellungslogik für Seitenpanel und Bericht

export const ORIGIN_LABEL = {
  ai: "KI",
  ai_partial: "Teilweise KI",
  unknown: "Herkunft unbekannt",
  web: "Website",
  human: "Mensch",
  approve: "Freigabe",
};

export function fmtTime(iso) {
  const d = new Date(iso);
  return d.toLocaleString("de-CH", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// Klasse/Farbe eines Ereignisses
export function kind(ev) {
  if (ev.type === "paste") return ev.origin;
  if (ev.type === "typing") return "human";
  if (ev.type === "approve") return "approve";
  return "unknown";
}

export function describe(ev) {
  const pct = ev.score != null ? Math.round(ev.score * 100) : null;
  switch (ev.type) {
    case "paste":
      if (ev.origin === "ai")
        return { title: `KI-Text aus ${ev.platform} eingefügt`, sub: `${ev.chars} Zeichen · Übereinstimmung ${pct}%` };
      if (ev.origin === "ai_partial")
        return { title: `Teilweise KI-Text aus ${ev.platform} eingefügt`, sub: `${ev.chars} Zeichen · Übereinstimmung ${pct}% (vor dem Einfügen bearbeitet oder gemischt)` };
      if (ev.origin === "web")
        return { title: `Text von Website eingefügt: ${ev.sourceHost}`, sub: `${ev.chars} Zeichen · Übereinstimmung ${pct}%${ev.sourceTitle ? " · " + ev.sourceTitle : ""}` };
      return { title: "Text eingefügt – Herkunft unbekannt", sub: `${ev.chars} Zeichen · keine passende Quelle erfasst` };
    case "typing":
      return { title: "Text selbst geschrieben", sub: `${ev.chars} Zeichen getippt` };
    case "approve":
      return {
        title: `Dokument freigegeben durch ${ev.user}`,
        sub: "Finale Entscheidung: Mensch" + (ev.shares ? ` · Endtext: ${ev.shares.human}% Mensch, ${ev.shares.ai}% KI${ev.shares.web ? `, ${ev.shares.web}% Website` : ""}, ${ev.shares.unknown}% unbekannt${ev.shares.pre ? `, ${ev.shares.pre}% bereits vorhanden` : ""}` : ""),
      };
    default:
      return { title: ev.type, sub: "" };
  }
}

export function composition(events) {
  const c = { human: 0, ai: 0, ai_partial: 0, unknown: 0, web: 0 };
  for (const ev of events) {
    if (ev.type === "typing") c.human += ev.chars || 0;
    if (ev.type === "paste") c[ev.origin] += ev.chars || 0;
  }
  return c;
}

export function approvalState(events) {
  let lastApprove = null, changedAfter = false;
  for (const ev of events) {
    if (ev.type === "approve") { lastApprove = ev; changedAfter = false; }
    else if (lastApprove && (ev.type === "paste" || ev.type === "typing")) changedAfter = true;
  }
  return { lastApprove, changedAfter };
}

export function toCSV(events, docs) {
  const head = ["Zeitpunkt", "Dokument", "Benutzer", "Ereignis", "Herkunft", "Quelle", "Übereinstimmung", "Zeichen", "KI-Prompt", "Chat-Link", "Text", "Hash"];
  const rows = events.map((ev) => [
    ev.ts, docs[ev.docId]?.name || ev.docId, ev.user, describe(ev).title, ORIGIN_LABEL[kind(ev)],
    ev.platform || "", ev.score ?? "", ev.chars ?? "", ev.sourcePrompt || "", ev.sourceUrl || "",
    ev.text || "", ev.hash,
  ]);
  return [head, ...rows]
    .map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(";"))
    .join("\r\n");
}

// --- Herkunft des Endtexts ---
export function refsFor(events, sources, doc) {
  const byId = Object.fromEntries(sources.map((s) => [s.id, s]));
  const refs = [];
  if (doc && doc.baseline && doc.baseline.trim()) {
    refs.push({ id: "baseline", label: "pre", text: doc.baseline, meta: { ts: doc.baselineTs } });
  }
  for (const ev of events) {
    if (ev.type !== "paste") continue;
    if (ev.origin === "unknown") {
      refs.push({ id: ev.id, label: "unknown", text: ev.text, meta: { ts: ev.ts, user: ev.user } });
    } else if (ev.sourceText) {
      // aus Kopiervorgang auf einer Website (KI-Tool oder andere Seite)
      refs.push({
        id: ev.id,
        label: ev.origin === "web" ? "web" : "ai",
        text: ev.sourceText,
        meta: { platform: ev.platform, host: ev.sourceHost, title: ev.sourceTitle, url: ev.sourceUrl, ts: ev.ts, user: ev.user },
      });
    } else {
      const ids = ev.sourceIds && ev.sourceIds.length ? ev.sourceIds : [ev.sourceId];
      let any = false;
      for (const id of ids) {
        const src = byId[id];
        if (!src) continue;
        any = true;
        refs.push({
          id: src.id,
          label: "ai",
          text: src.text,
          meta: { platform: src.platform || ev.platform, prompt: src.prompt || ev.sourcePrompt, url: src.url || ev.sourceUrl, ts: ev.ts, user: ev.user },
        });
      }
      // Quelle nicht mehr vorhanden -> eingefügten Text als Referenz nehmen
      if (!any) refs.push({ id: ev.id, label: "ai", text: ev.text, meta: { platform: ev.platform, prompt: ev.sourcePrompt, url: ev.sourceUrl, ts: ev.ts, user: ev.user } });
    }
  }
  return refs;
}

export const PROV_LABEL = { pre: "Bereits vorhanden", web: "Von Website", ai: "KI unverändert", human: "Mensch", unknown: "Eingefügt, unbekannt", mixed: "KI-Wort, vom Menschen geändert" };

// HTML des Endtexts mit Markierung pro Wort/Zeichen
export function provenanceHTML(analysis) {
  let idx = 0;
  return analysis.paragraphs.map((p) => {
    const inner = p.words.map((o) => {
      const i = idx++;
      if (o.chars) {
        const chars = [...o.w];
        let html = "", cur = null, buf = "";
        const close = () => { if (buf) html += `<span class="p-${cur}">${esc(buf)}</span>`; buf = ""; };
        chars.forEach((c, k) => { if (o.chars[k] !== cur) { close(); cur = o.chars[k]; } buf += c; });
        close();
        return `<span class="w w-mixed" data-i="${i}">${html}</span>`;
      }
      return `<span class="w p-${o.label}" data-i="${i}">${esc(o.w)}</span>`;
    }).join(" ");
    return `<p>${inner}</p>`;
  }).join("");
}

export function flatWords(analysis) {
  return analysis.paragraphs.flatMap((p) => p.words);
}

// Originaler Kontext eines Worts in der KI-Antwort bzw. im eingefügten Text
export function contextHTML(o) {
  const ref = o.ref;
  if (!ref || o.refIdx == null) return "";
  const w = ref.words;
  const isEnd = (x) => /[.!?:]["')»]*$/.test(x);
  // Satzanfang und -ende um das Wort herum suchen (max. 25 Wörter je Seite)
  let a = o.refIdx, b = o.refIdx;
  while (a > 0 && o.refIdx - a < 25 && !isEnd(w[a - 1])) a--;
  while (b < w.length - 1 && b - o.refIdx < 25 && !isEnd(w[b])) b++;
  const parts = [];
  for (let k = a; k <= b; k++) {
    let cls = "";
    if (k === o.refIdx) cls = "ctx-hit";
    else if (k >= o.runFrom && k <= o.runTo) cls = "ctx-run";
    parts.push(cls ? `<span class="${cls}">${esc(w[k])}</span>` : esc(w[k]));
  }
  return (a > 0 ? "… " : "") + parts.join(" ") + (b < w.length - 1 ? " …" : "");
}
