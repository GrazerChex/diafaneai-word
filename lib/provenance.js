// DiafaneAI – Herkunft des Endtexts, Wort für Wort und Zeichen für Zeichen
//
// Vorgehen:
// 1. Der aktuelle Dokumenttext wird in Absätze und Wörter zerlegt.
// 2. Für jeden Absatz wird die am besten passende Referenz gesucht
//    (erfasste KI-Antwort oder eingefügter Text unbekannter Herkunft).
// 3. Wortweiser Abgleich (längste gemeinsame Teilfolge): gleiche Wörter
//    stammen aus der Referenz, alle anderen hat ein Mensch geschrieben/geändert.
// 4. Ersetzte Wörter (z.B. "festgestellt" -> "festgestellte") werden
//    zusätzlich Zeichen für Zeichen verglichen.

import { normalize } from "./match.js";

const PARA_MIN_SCORE = 0.1;

function clean(s) {
  return (s || "")
    .normalize("NFKC")
    .replace(/[​-‍﻿]/g, "")
    .replace(/ /g, " ")
    .replace(/[‘’‚‛]/g, "'")
    .replace(/[“”„‟]/g, '"')
    .replace(/[–—]/g, "–");
}

function wordsOf(s) {
  return clean(s).split(/\s+/).filter(Boolean);
}

function shingleSet(words, k = 3) {
  const w = words.map((x) => normalize(x)).filter(Boolean);
  const set = new Set();
  if (w.length < k) { if (w.length) set.add(w.join(" ")); return set; }
  for (let i = 0; i <= w.length - k; i++) set.add(w.slice(i, i + k).join(" "));
  return set;
}

// LCS-Abgleich zweier Folgen; liefert Operationen ["eq"|"ins"|"del", a?, b?]
function diff(a, b, eq = (x, y) => x === y) {
  const m = a.length, n = b.length;
  const W = n + 1;
  const dp = new Uint32Array((m + 1) * W);
  for (let i = m - 1; i >= 0; i--)
    for (let j = n - 1; j >= 0; j--)
      dp[i * W + j] = eq(a[i], b[j]) ? dp[(i + 1) * W + j + 1] + 1 : Math.max(dp[(i + 1) * W + j], dp[i * W + j + 1]);
  const ops = [];
  let i = 0, j = 0;
  while (i < m && j < n) {
    if (eq(a[i], b[j])) { ops.push(["eq", i, j]); i++; j++; }
    else if (dp[(i + 1) * W + j] >= dp[i * W + j + 1]) { ops.push(["ins", i, null]); i++; } // nur im Dokument
    else { ops.push(["del", null, j]); j++; }                                               // nur in Referenz
  }
  while (i < m) ops.push(["ins", i++, null]);
  while (j < n) ops.push(["del", null, j++]);
  return ops;
}

function charSimilarity(x, y) {
  const ops = diff([...x], [...y]);
  const same = ops.filter((o) => o[0] === "eq").length;
  return (2 * same) / (x.length + y.length || 1);
}

// Zeichenweise Herkunft eines veränderten Worts
function charLabels(docWord, refWord, refLabel) {
  const a = [...docWord];
  const ops = diff(a, [...refWord]);
  const labels = new Array(a.length).fill("human");
  for (const [t, i] of ops) if (t === "eq") labels[i] = refLabel;
  return labels;
}

// refs: [{id, label: "ai"|"unknown", text, meta}]
export function analyze(docText, refs) {
  const paragraphs = clean(docText).split(/\n+/).map((p) => p.trim()).filter(Boolean);
  const prepared = refs
    .filter((r) => r.text && r.text.trim())
    .map((r) => {
      const words = wordsOf(r.text);
      return { ...r, words, sh: shingleSet(words), norm: " " + normalize(r.text) + " " };
    });

  const result = [];
  const totals = { ai: 0, human: 0, unknown: 0, web: 0, pre: 0 };

  for (const para of paragraphs) {
    const words = wordsOf(para);
    const pSh = shingleSet(words);
    let best = null, bestScore = 0;
    for (const r of prepared) {
      let score;
      if (words.length < 3) {
        // kurze Absätze: kommen sie wortgenau in der Quelle vor?
        const n = normalize(para);
        score = n && r.norm.includes(" " + n + " ") ? 1 : 0;
      } else {
        let hit = 0;
        for (const s of pSh) if (r.sh.has(s)) hit++;
        score = pSh.size ? hit / pSh.size : 0;
      }
      // KI bevorzugen, wenn gleich gut
      const rank = (l) => (l === "ai" ? 3 : l === "web" ? 2 : l === "unknown" ? 1 : 0);
      if (score > bestScore || (score === bestScore && score > 0 && rank(r.label) > rank(best?.label))) {
        best = r; bestScore = score;
      }
    }

    const out = words.map((w) => ({ w, label: "human", chars: null, ref: null }));
    if (best && bestScore >= PARA_MIN_SCORE) {
      const ops = diff(words, best.words);
      // Gruppen aus eingefügten/gelöschten Wörtern zwischen den gleichen Wörtern
      let ins = [], del = [];
      const flush = () => {
        const n = Math.min(ins.length, del.length);
        for (let k = 0; k < n; k++) {
          const dw = words[ins[k]], rw = best.words[del[k]];
          if (Math.min(dw.length, rw.length) >= 4 && charSimilarity(dw, rw) >= 0.5) {
            out[ins[k]].chars = charLabels(dw, rw, best.label);
            out[ins[k]].label = "mixed";
            out[ins[k]].ref = best;
            out[ins[k]].was = rw;
            out[ins[k]].refIdx = del[k];
          }
        }
        ins = []; del = [];
      };
      for (const [t, i, j] of ops) {
        if (t === "eq") { flush(); out[i].label = best.label; out[i].ref = best; out[i].refIdx = j; }
        else if (t === "ins") ins.push(i);
        else del.push(j);
      }
      flush();
    }

    // Zusammenhängende Übereinstimmungen (gleiche Reihenfolge wie in der Quelle)
    let start = 0;
    for (let i = 0; i <= out.length; i++) {
      const cont = i < out.length && i > start && out[i].ref && out[i].ref === out[i - 1].ref &&
        out[i].refIdx === out[i - 1].refIdx + 1;
      if (i === out.length || (!cont && i > start) || !out[i]?.ref) {
        // Lauf [start, i) abschliessen
        if (start < i && out[start].ref) {
          for (let k = start; k < i; k++) {
            out[k].runLen = i - start;
            out[k].runFrom = out[start].refIdx;
            out[k].runTo = out[i - 1].refIdx;
          }
        }
        start = i < out.length && out[i].ref ? i : i + 1;
      }
    }

    for (const o of out) {
      if (o.chars) for (const c of o.chars) totals[c]++;
      else totals[o.label] += [...o.w].length;
    }
    result.push({ words: out, ref: bestScore >= PARA_MIN_SCORE ? best : null });
  }
  return { paragraphs: result, totals };
}
