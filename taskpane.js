// DiafaneAI – Word-Add-in (Seitenpanel)
// Läuft in Word Desktop (Mac/Windows) und Word Online.
//  - liest regelmässig den Dokumenttext
//  - erkennt neu eingefügten Text (grosser Block auf einmal) und getippten Text
//  - fragt den Quellen-Anbieter (Demo lokal oder Server), woher Eingefügtes stammt
//  - zeigt Herkunft pro Wort/Zeichen, Freigabe und Audit Trail
//  - speichert den Audit Trail im Dokument selbst (wandert mit der .docx-Datei)

import { sha256 } from "./lib/match.js";
import { analyze } from "./lib/provenance.js";
import { describe, kind, esc, fmtTime, approvalState, toCSV, ORIGIN_LABEL, refsFor, provenanceHTML, flatWords, contextHTML } from "./lib/view.js";
import { LocalProvider, ServerProvider } from "./lib/provider.js";

const POLL_MS = 1500;
const PASTE_MIN_CHARS = 25;     // so viel neuer Text auf einmal gilt als "eingefügt"
const MATCH_AI = 0.7, MATCH_PARTIAL = 0.3;
const SETTINGS_KEY = "diafane";

const $ = (id) => document.getElementById(id);
let data = { events: [], baseline: null, baselineTs: null, docId: null };
let user = localStorage.getItem("diafane.user") || "";
let provider = makeProvider();
let prevText = null;
let currentText = "";
let textTs = null;
let analysis = null;
let saveTimer = null;
let typedBuffer = 0;
let busy = false;

function makeProvider() {
  const url = localStorage.getItem("diafane.serverUrl");
  if (url) return new ServerProvider({ baseUrl: url, apiKey: localStorage.getItem("diafane.serverKey"), user });
  return new LocalProvider();
}

// ---------- Dokument lesen & speichern ----------
async function readText() {
  return Word.run(async (ctx) => {
    const paras = ctx.document.body.paragraphs;
    paras.load("items/text");
    await ctx.sync();
    return paras.items.map((p) => p.text).join("\n");
  });
}

function loadSettings() {
  const raw = Office.context.document.settings.get(SETTINGS_KEY);
  if (raw) {
    try { data = { ...data, ...JSON.parse(raw) }; } catch {}
  }
  if (!data.docId) data.docId = crypto.randomUUID();
}

function saveSettings() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    Office.context.document.settings.set(SETTINGS_KEY, JSON.stringify(data));
    // Panel beim nächsten Öffnen des Dokuments automatisch anzeigen
    Office.context.document.settings.set("Office.AutoShowTaskpaneWithDocument", true);
    Office.context.document.settings.saveAsync(() => {});
  }, 800);
}

// ---------- Audit Trail (Hashkette) ----------
function eventCore(ev) {
  const { hash, prevHash, ...core } = ev;
  return JSON.stringify(core, Object.keys(core).sort());
}
async function addEvent(ev) {
  const prev = data.events.length ? data.events[data.events.length - 1].hash : "GENESIS";
  ev.id = crypto.randomUUID();
  ev.ts = ev.ts || new Date().toISOString();
  ev.user = user || "Unbekannt";
  ev.docId = data.docId;
  ev.prevHash = prev;
  ev.hash = await sha256(prev + eventCore(ev));
  data.events.push(ev);
  saveSettings();
  provider.logEvent(ev, { id: data.docId, name: docName() });
  return ev;
}
async function verifyChain() {
  let prev = "GENESIS";
  for (const ev of data.events) {
    if (ev.prevHash !== prev || ev.hash !== (await sha256(prev + eventCore(ev)))) return false;
    prev = ev.hash;
  }
  return true;
}
function docName() {
  try {
    const url = Office.context.document.url || "";
    return decodeURIComponent(url.split(/[\\/]/).pop() || "") || "Word-Dokument";
  } catch { return "Word-Dokument"; }
}

// ---------- Änderungen erkennen ----------
// Vergleicht alten und neuen Text: gemeinsamer Anfang/Ende -> dazwischen ist das Neue.
export function insertedText(prev, cur) {
  let p = 0;
  const max = Math.min(prev.length, cur.length);
  while (p < max && prev[p] === cur[p]) p++;
  let s = 0;
  while (s < max - p && prev[prev.length - 1 - s] === cur[cur.length - 1 - s]) s++;
  return cur.slice(p, cur.length - s);
}

async function onTextChanged(prev, cur) {
  const ins = insertedText(prev, cur).trim();
  if (!ins) return; // nur gelöscht
  if (ins.length >= PASTE_MIN_CHARS && /\s/.test(ins)) {
    await flushTyping();
    await handlePaste(ins);
  } else {
    typedBuffer += ins.length;
  }
}

async function flushTyping() {
  if (!typedBuffer) return;
  const n = typedBuffer;
  typedBuffer = 0;
  const last = data.events[data.events.length - 1];
  if (last && last.type === "typing" && last.user === (user || "Unbekannt") && Date.now() - Date.parse(last.endTs || last.ts) < 120000) {
    // fortlaufendes Tippen zusammenfassen (letzter Eintrag -> Kette bleibt gültig)
    data.events.pop();
    last.chars += n;
    last.endTs = new Date().toISOString();
    last.prevHash = data.events.length ? data.events[data.events.length - 1].hash : "GENESIS";
    last.hash = await sha256(last.prevHash + eventCore(last));
    data.events.push(last);
    saveSettings();
  } else {
    await addEvent({ type: "typing", chars: n, endTs: new Date().toISOString() });
  }
}

async function handlePaste(text) {
  let m = { score: 0, source: null };
  try { m = await provider.match(text); } catch {}
  const s = m.source;
  let origin = "unknown";
  if (s && m.score >= MATCH_PARTIAL) {
    origin = s.label === "web" ? "web" : m.score >= MATCH_AI ? "ai" : "ai_partial";
  }
  await addEvent({
    type: "paste",
    origin,
    score: Math.round(m.score * 100) / 100,
    chars: text.length,
    text: text.slice(0, 5000),
    platform: origin === "unknown" ? null : s.platform,
    sourceText: origin === "unknown" ? null : (s.text || "").slice(0, 20000),
    sourceUrl: origin === "unknown" ? null : s.url || null,
    sourceHost: origin === "unknown" ? null : s.host || null,
    sourceTitle: origin === "unknown" ? null : s.title || null,
    sourcePrompt: origin === "unknown" ? null : (s.prompt || "").slice(0, 500),
    sourceCapturedAt: origin === "unknown" ? null : s.capturedAt || null,
  });
}

async function poll() {
  if (busy) return;
  busy = true;
  try {
    const cur = await readText();
    if (prevText === null) {
      prevText = cur;
      if (data.baseline == null) { data.baseline = cur; data.baselineTs = new Date().toISOString(); saveSettings(); }
    } else if (cur !== prevText) {
      await onTextChanged(prevText, cur);
      prevText = cur;
    } else if (typedBuffer) {
      await flushTyping(); // Tipp-Pause
    }
    if (cur !== currentText || !analysis) {
      currentText = cur;
      textTs = new Date().toISOString();
      render(true);
    }
  } catch (e) {
    console.warn("DiafaneAI poll", e);
  } finally {
    busy = false;
  }
}

// ---------- Anzeige ----------
const PARTS = [["human", "Mensch"], ["ai", "KI"], ["web", "Website"], ["unknown", "Eingefügt, unbekannt"], ["pre", "Bereits vorhanden"]];

async function render(textChanged) {
  $("userCard").classList.toggle("hidden", !!user);
  $("userName").textContent = user || "–";

  const doc = { baseline: data.baseline, baselineTs: data.baselineTs };
  analysis = analyze(currentText, refsFor(data.events, [], doc));
  $("prov").innerHTML = provenanceHTML(analysis) || `<span class="muted small">Das Dokument ist leer.</span>`;
  $("provTs").textContent = textTs ? `Stand ${fmtTime(textTs).slice(-8)}` : "";

  const c = analysis.totals;
  const total = PARTS.reduce((a, [k]) => a + (c[k] || 0), 0) || 1;
  $("compBar").innerHTML = PARTS.map(([k]) => `<span class="b-${k}" style="width:${((c[k] || 0) / total) * 100}%"></span>`).join("");
  $("compLegend").innerHTML = PARTS.map(([k, l]) => `<div><i class="b-${k}"></i>${l}: <b>${Math.round(((c[k] || 0) / total) * 100)}%</b></div>`).join("");

  const { lastApprove, changedAfter } = approvalState(data.events);
  if (!lastApprove) $("approvalStatus").innerHTML = `<span class="muted">Noch nicht freigegeben.</span>`;
  else if (changedAfter) $("approvalStatus").innerHTML = `<span class="warn">Nach der Freigabe durch ${esc(lastApprove.user)} (${fmtTime(lastApprove.ts)}) geändert – erneute Freigabe nötig.</span>`;
  else $("approvalStatus").innerHTML = `<span class="approved">✓ Freigegeben durch ${esc(lastApprove.user)}</span><div class="muted small">${fmtTime(lastApprove.ts)} · Finale Entscheidung: Mensch</div>`;
  $("approveBtn").disabled = !user || (lastApprove && !changedAfter);

  $("trail").innerHTML = [...data.events].reverse().map((ev) => {
    const k = kind(ev), d = describe(ev);
    let detail = "";
    if (ev.type === "paste") {
      detail = `<details><summary>Details</summary>
        <div class="small muted">Eingefügter Text:</div><div class="quote">${esc(ev.text)}</div>
        ${ev.sourcePrompt ? `<div class="small muted" style="margin-top:6px">Prompt / Adresse:</div><div class="quote">${esc(ev.sourcePrompt)}</div>` : ""}
      </details>`;
    }
    return `<li class="c-${k}">
      <div><span class="chip b-${k}">${ORIGIN_LABEL[k]}</span><span class="title">${esc(d.title)}</span></div>
      <div class="meta">${fmtTime(ev.ts)} · ${esc(ev.user)}</div>
      <div class="meta">${esc(d.sub)}</div>${detail}</li>`;
  }).join("") || `<li class="muted small">Noch keine Einträge. Tippe oder füge Text ein.</li>`;

  $("integrity").innerHTML = (await verifyChain())
    ? `<span class="approved">🔒 Integrität geprüft</span>` : `<span class="warn">⚠ Integrität verletzt</span>`;

  const st = await provider.status();
  $("srcStatus").textContent = st.label;
  $("srcDot").classList.toggle("on", st.ok);
}

// Wort antippen -> Herkunft + originaler Kontext
$("prov").addEventListener("click", (e) => {
  const el = e.target.closest(".w");
  if (!el || !analysis) return;
  document.querySelectorAll(".prov .w.sel").forEach((x) => x.classList.remove("sel"));
  el.classList.add("sel");
  const o = flatWords(analysis)[+el.dataset.i];
  const ref = o.ref;
  let html = `<b>«${esc(o.w)}»</b> – `;
  if (o.label === "pre") html += `war bereits im Dokument, als DiafaneAI es zum ersten Mal geöffnet hat (${fmtTime(ref.meta.ts)}).`;
  else if (o.label === "human") html += "von einem Menschen geschrieben.";
  else {
    const src = ref.label === "ai" ? `KI-Antwort von <b>${esc(ref.meta.platform)}</b>`
      : ref.label === "web" ? `Website <b>${esc(ref.meta.host || ref.meta.platform || "")}</b>` : "eingefügtem Text unbekannter Herkunft";
    html += o.label === "mixed" ? `ursprünglich «${esc(o.was)}» aus ${src}; fett markierte Zeichen hat ein Mensch geändert.` : `aus ${src}.`;
    const ctx = contextHTML(o);
    if (ctx) {
      const run = o.runLen || 1;
      html += `<div class="ctx"><div class="small muted">Originaler Kontext in der Quelle:</div><div class="ctxtext">${ctx}</div>
        <div class="small muted">${run} Wort/Wörter in Folge identisch</div>
        ${run < 4 ? `<div class="warn small">Nur wenige Wörter stimmen überein – möglicherweise Zufall.</div>` : ""}</div>`;
    }
    if (ref.meta?.prompt) html += `<div style="margin-top:4px">Prompt: <i>${esc(ref.meta.prompt.slice(0, 200))}</i></div>`;
  }
  $("provInfo").innerHTML = html;
  $("provInfo").classList.remove("muted");
});

// ---------- Im Dokument markieren ----------
const HIGHLIGHT = { ai: "#E0D8FF", web: "#CDEFF2", unknown: "#FCE9B8", human: null, pre: null, mixed: "#E0D8FF" };

async function markDocument() {
  await Word.run(async (ctx) => {
    const paras = ctx.document.body.paragraphs;
    paras.load("items/text");
    await ctx.sync();
    const nonEmpty = paras.items.filter((p) => p.text.trim());
    const pending = [];
    analysis.paragraphs.forEach((ap, i) => {
      const para = nonEmpty[i];
      if (!para) return;
      // zusammenhängende Wortfolgen gleicher Herkunft
      let run = [], label = null;
      const flush = () => {
        const color = HIGHLIGHT[label];
        if (color && run.length) {
          for (let k = 0; k < run.length; k += 25) {
            const phrase = run.slice(k, k + 25).join(" ");
            if (phrase.length > 250) continue;
            const hits = para.search(phrase, { matchCase: true });
            hits.load("items");
            hits.__color = color;
            pending.push(hits);
          }
        }
        run = [];
      };
      for (const o of ap.words) {
        const l = o.label;
        if (l !== label) { flush(); label = l; }
        run.push(o.w);
      }
      flush();
    });
    await ctx.sync();
    for (const hits of pending) {
      if (hits.items.length) hits.items[0].font.highlightColor = hits.__color;
    }
    await ctx.sync();
  });
}

async function unmarkDocument() {
  await Word.run(async (ctx) => {
    ctx.document.body.font.highlightColor = null;
    await ctx.sync();
  });
}

// ---------- Aktionen ----------
$("userSave").onclick = () => {
  const v = $("userInput").value.trim();
  if (!v) return;
  user = v;
  localStorage.setItem("diafane.user", v);
  provider = makeProvider();
  render();
};
$("userChange").onclick = (e) => { e.preventDefault(); $("userInput").value = user; $("userCard").classList.remove("hidden"); };
$("settingsToggle").onclick = (e) => {
  e.preventDefault();
  $("serverUrl").value = localStorage.getItem("diafane.serverUrl") || "";
  $("settings").classList.toggle("hidden");
};
$("serverSave").onclick = () => {
  const url = $("serverUrl").value.trim();
  if (url) localStorage.setItem("diafane.serverUrl", url); else localStorage.removeItem("diafane.serverUrl");
  if ($("serverKey").value) localStorage.setItem("diafane.serverKey", $("serverKey").value);
  provider = makeProvider();
  $("demoCard").classList.toggle("hidden", provider.kind !== "local");
  $("settings").classList.add("hidden");
  render();
};
$("demoAdd").onclick = async () => {
  const text = $("demoText").value.trim();
  if (text.length < 15) { $("demoMsg").textContent = "Bitte einen längeren Text einfügen."; return; }
  const [label, platform] = $("demoPlatform").value.split("|");
  const extra = $("demoPrompt").value.trim();
  await provider.addCapture({
    label, platform, text,
    prompt: label === "ai" ? extra : "",
    url: label === "web" ? extra : "",
    host: label === "web" ? (extra.replace(/^https?:\/\//, "").split("/")[0] || "Website") : "",
  });
  $("demoText").value = ""; $("demoPrompt").value = "";
  $("demoMsg").textContent = `Erfasst als ${platform}. Füge den Text jetzt ins Dokument ein.`;
  render();
};
$("approveBtn").onclick = async () => {
  const t = analysis.totals, sum = t.ai + t.human + t.unknown + t.web + t.pre || 1;
  const pc = (x) => Math.round((x / sum) * 100);
  await addEvent({
    type: "approve",
    textHash: await sha256(currentText),
    textChars: currentText.length,
    shares: { ai: pc(t.ai), human: pc(t.human), web: pc(t.web), unknown: pc(t.unknown), pre: pc(t.pre) },
  });
  render();
};
$("markBtn").onclick = () => markDocument().catch((e) => { $("provInfo").textContent = "Markieren nicht möglich: " + e.message; });
$("unmarkBtn").onclick = () => unmarkDocument().catch(() => {});
$("copyCsv").onclick = () => {
  const csv = toCSV(data.events, { [data.docId]: { name: docName() } });
  const ta = document.createElement("textarea");
  ta.value = csv.replace(/;/g, "\t").replace(/"/g, "");
  document.body.appendChild(ta); ta.select();
  try { document.execCommand("copy"); $("copyCsv").textContent = "Kopiert – in Excel einfügen"; } catch {}
  ta.remove();
  setTimeout(() => ($("copyCsv").textContent = "Audit Trail kopieren (für Excel)"), 2500);
};
$("resetBtn").onclick = (e) => {
  e.preventDefault();
  const a = $("resetBtn");
  if (!a.dataset.armed) {
    a.dataset.armed = "1"; a.textContent = "Wirklich zurücksetzen? Nochmals klicken.";
    setTimeout(() => { delete a.dataset.armed; a.textContent = "Audit Trail dieses Dokuments zurücksetzen"; }, 4000);
    return;
  }
  data = { events: [], baseline: currentText, baselineTs: new Date().toISOString(), docId: data.docId };
  saveSettings(); render();
};

// ---------- Start ----------
if (typeof Office === "undefined") {
  $("notOffice").classList.remove("hidden");
} else {
  Office.onReady((info) => {
    if (info.host !== Office.HostType.Word) { $("notOffice").classList.remove("hidden"); return; }
    loadSettings();
    $("demoCard").classList.toggle("hidden", provider.kind !== "local");
    poll();
    setInterval(poll, POLL_MS);
    try {
      Office.context.document.addHandlerAsync(Office.EventType.DocumentSelectionChanged, () => setTimeout(poll, 50));
    } catch {}
  });
}
