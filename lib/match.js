// DiafaneAI – Text-Fingerabdruck und Abgleich
// Idee: Jede KI-Antwort wird in überlappende Wortgruppen (Shingles) zerlegt.
// Eingefügter Text wird gleich zerlegt; der Anteil seiner Wortgruppen,
// der in einer KI-Antwort vorkommt, ist der Übereinstimmungswert (0–1).

export const SHINGLE_SIZE = 4;
export const THRESHOLD_AI = 0.7;      // ab hier: "aus KI übernommen"
export const THRESHOLD_PARTIAL = 0.1; // ab hier: "teilweise KI / bearbeitet"

export function normalize(text) {
  return (text || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[‘’‚‛]/g, "'")
    .replace(/[“”„‟«»]/g, '"')
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export function tokens(text) {
  const n = normalize(text);
  return n ? n.split(" ") : [];
}

export function shingles(toks, k = SHINGLE_SIZE) {
  const set = new Set();
  if (toks.length < k) {
    if (toks.length) set.add(toks.join(" "));
    return set;
  }
  for (let i = 0; i <= toks.length - k; i++) set.add(toks.slice(i, i + k).join(" "));
  return set;
}

// Liefert {score, source} für die beste passende KI-Antwort.
export function bestMatch(pastedText, sources) {
  const pTok = tokens(pastedText);
  if (!pTok.length) return { score: 0, source: null };
  const pNorm = pTok.join(" ");
  const pSh = shingles(pTok);
  let best = { score: 0, source: null };

  for (const src of sources) {
    const sNorm = src.norm || normalize(src.text);
    let score;
    if (sNorm.includes(pNorm)) {
      score = 1; // exakt (oder exakter Ausschnitt) übernommen
    } else if (pTok.length < SHINGLE_SIZE) {
      score = 0; // zu kurz für unscharfen Abgleich
    } else {
      const sSh = shingles(sNorm.split(" "));
      let hit = 0;
      for (const s of pSh) if (sSh.has(s)) hit++;
      score = hit / pSh.size;
    }
    if (score > best.score) best = { score, source: src };
    if (score === 1) break;
  }
  return best;
}

export function classify(score) {
  if (score >= THRESHOLD_AI) return "ai";
  if (score >= THRESHOLD_PARTIAL) return "ai_partial";
  return "unknown";
}

export async function sha256(str) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Abdeckung des eingefügten Texts durch ALLE erfassten KI-Antworten zusammen
// (wichtig, wenn eine Antwort in mehreren Teilen erfasst wurde).
export function coverage(pastedText, sources) {
  const pTok = tokens(pastedText);
  if (!pTok.length) return { score: 0, contributors: [] };
  const pNorm = pTok.join(" ");
  if (pTok.length < SHINGLE_SIZE) {
    const src = sources.find((s) => (s.norm || normalize(s.text)).includes(pNorm));
    return src ? { score: 1, contributors: [{ source: src, hits: 1 }] } : { score: 0, contributors: [] };
  }
  const pSh = shingles(pTok);
  const covered = new Set();
  const contributors = [];
  for (const src of sources) {
    const sSh = shingles((src.norm || normalize(src.text)).split(" "));
    let hits = 0;
    for (const s of pSh) if (sSh.has(s)) { hits++; covered.add(s); }
    if (hits >= 2 || (hits && hits === pSh.size)) contributors.push({ source: src, hits });
  }
  contributors.sort((a, b) => b.hits - a.hits);
  return { score: covered.size / pSh.size, contributors };
}
