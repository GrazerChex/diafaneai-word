// DiafaneAI – Quellen-Anbieter
//
// Das Add-in fragt einen "Provider", woher eingefügter Text stammt.
//  - LocalProvider:  Demo-Modus. Quellen werden im Panel erfasst (simuliert die
//                    Browser-Erweiterung) und lokal auf diesem Rechner gespeichert.
//  - ServerProvider: spricht mit dem DiafaneAI-Server (Schnittstelle siehe API.md).
//                    Die Browser-Erweiterung meldet Kopiervorgänge an denselben Server.
//
// Beide liefern dasselbe Format:
//   match(text) -> { score: 0..1, source: { label: "ai"|"web", platform, host, title,
//                                          url, prompt, text, capturedAt } | null }

import { bestMatch, normalize, tokens, shingles, sha256 } from "./match.js";

const LS_KEY = "diafane.sources";
const MAX_LOCAL = 200;

export class LocalProvider {
  constructor() { this.kind = "local"; }

  list() {
    try { return JSON.parse(localStorage.getItem(LS_KEY) || "[]"); } catch { return []; }
  }

  async addCapture(c) {
    const all = this.list();
    all.push({ id: crypto.randomUUID(), capturedAt: new Date().toISOString(), ...c, norm: normalize(c.text) });
    try { localStorage.setItem(LS_KEY, JSON.stringify(all.slice(-MAX_LOCAL))); } catch {}
  }

  clear() { try { localStorage.removeItem(LS_KEY); } catch {} }

  async match(text) {
    const { score, source } = bestMatch(text, this.list());
    return { score, source };
  }

  async logEvent() { /* lokal: Audit Trail liegt im Dokument */ }
  async status() { return { ok: true, label: `Demo-Modus (lokal), ${this.list().length} Quellen` }; }
}

// Fingerabdruck: gehashte Wortgruppen. Der Server sieht so keinen Klartext.
export async function fingerprint(text) {
  const sh = [...shingles(tokens(text))];
  const hashes = await Promise.all(sh.map((s) => sha256(s).then((h) => h.slice(0, 16))));
  return [...new Set(hashes)];
}

export class ServerProvider {
  constructor({ baseUrl, apiKey, user }) {
    this.kind = "server";
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.apiKey = apiKey;
    this.user = user;
  }

  async call(path, body) {
    const res = await fetch(this.baseUrl + path, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.apiKey || ""}` },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) throw new Error(`Server antwortet mit ${res.status}`);
    return res.json();
  }

  async addCapture(c) {
    await this.call("/v1/captures", {
      user: this.user,
      label: c.label, platform: c.platform, host: c.host, title: c.title, url: c.url,
      prompt: c.prompt, text: c.text, fingerprint: await fingerprint(c.text),
    });
  }

  async match(text) {
    const r = await this.call("/v1/match", { user: this.user, fingerprint: await fingerprint(text), sinceHours: 24 });
    return { score: r.score || 0, source: r.source || null };
  }

  async logEvent(ev, doc) {
    try { await this.call("/v1/events", { user: this.user, document: doc, event: ev }); } catch {}
  }

  async status() {
    try { const r = await this.call("/v1/health"); return { ok: true, label: `Server verbunden${r.name ? " · " + r.name : ""}` }; }
    catch (e) { return { ok: false, label: `Server nicht erreichbar (${e.message})` }; }
  }
}
