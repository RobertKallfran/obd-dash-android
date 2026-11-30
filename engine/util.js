export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function nowIso() {
  const d = new Date(), p = (n) => String(n).padStart(2, "0");
  const off = -d.getTimezoneOffset(), a = Math.abs(off);
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}` +
    `${off >= 0 ? "+" : "-"}${p(Math.floor(a / 60))}:${p(a % 60)}`;
}

export class HttpError extends Error {
  constructor(status, detail) { super(detail); this.status = status; this.detail = detail; }
}

export const rnd = (x, n = 0) => { if (x == null) return null; const k = 10 ** n; return Math.round(x * k) / k; };
export const gauss = (mu = 0, sd = 1) => {
  const u = 1 - Math.random(), v = Math.random();
  return mu + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
};
export const clone = (o) => JSON.parse(JSON.stringify(o));

/** Armazenamento JSON simples (localStorage; em memória se não houver, como nos testes). */
const mem = new Map();
export class JsonStore {
  constructor(key) { this.key = "obd." + key; }
  load(fallback) {
    try {
      const raw = (globalThis.localStorage ? globalThis.localStorage.getItem(this.key) : mem.get(this.key));
      if (raw == null) return fallback;
      return JSON.parse(raw);
    } catch { return fallback; }
  }
  save(obj) {
    const raw = JSON.stringify(obj);
    try {
      if (globalThis.localStorage) globalThis.localStorage.setItem(this.key, raw); else mem.set(this.key, raw);
    } catch { /* sem espaço ou bloqueado: segue sem persistir */ }
  }
}
