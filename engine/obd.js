/** Decodificação OBD-II (modos 01, 03, 04, 09) a partir do texto devolvido pelo ELM327. */

import { PIDS as PID_TABLE } from "./data.js";

// sinal -> { num, f(A,B,C,D), n }. As fórmulas vêm do mesmo texto usado pelo Python (backend/pids.py).
export const PIDS = {};
for (const [key, [num, expr]] of Object.entries(PID_TABLE)) {
  PIDS[key] = { num, n: Math.max(...[..."ABCD"].map((c, i) => (expr.includes(c) ? i + 1 : 0)), 1),
                f: new Function("A", "B", "C", "D", `return (${expr});`) };
}

/** Aplica a fórmula do sinal aos bytes de dados da resposta; null se faltar byte ou der erro. */
export function decode(key, data) {
  const p = PIDS[key];
  if (!p || data.length < p.n) return null;
  const v = p.f(data[0] ?? 0, data[1] ?? 0, data[2] ?? 0, data[3] ?? 0);
  return Number.isFinite(v) ? v : null;
}

const ERRORS = [
  ["UNABLE TO CONNECT", "O adaptador não conseguiu falar com a central (ignição ligada? adaptador bem encaixado?)."],
  ["BUS INIT", "Falha ao iniciar a comunicação com a central (BUS INIT)."],
  ["CAN ERROR", "Erro de barramento CAN."],
  ["BUS BUSY", "Barramento ocupado."],
  ["FB ERROR", "Erro de barramento (FB)."],
  ["BUFFER FULL", "Buffer do adaptador cheio."],
];

/** Texto de erro do adaptador, se as linhas indicarem um. "BUS INIT: OK" não é erro. */
export function adapterError(lines) {
  for (const line of lines) {
    const up = line.toUpperCase();
    for (const [key, text] of ERRORS) {
      if (!up.includes(key)) continue;
      if (key === "BUS INIT" && !up.includes("ERROR")) continue;
      return text;
    }
    if (up.trim() === "?") return "O adaptador não entendeu o comando.";
  }
  return null;
}

export const noData = (lines) => lines.some((l) => l.toUpperCase().includes("NO DATA")) || lines.length === 0;

/** Linhas do ELM (ATH0, ATS0) -> lista de respostas, cada uma um array de bytes.
 *  Junta quadros CAN longos ("0: ...", "1: ...") e ignora o cabeçalho de tamanho ("014"). */
export function responses(lines) {
  const out = [], mf = [];
  for (const raw of lines) {
    const s = raw.replace(/\s+/g, "").toUpperCase();
    let m;
    if ((m = /^([0-9A-F]):([0-9A-F]*)$/.exec(s))) { mf[parseInt(m[1], 16)] = m[2]; continue; }
    if (/^[0-9A-F]{3}$/.test(s)) continue;
    if (s && s.length % 2 === 0 && /^[0-9A-F]+$/.test(s)) out.push(hexToBytes(s));
  }
  if (mf.length) out.push(hexToBytes(mf.filter((x) => x != null).join("")));
  return out;
}

export function hexToBytes(s) {
  const b = [];
  for (let i = 0; i + 1 < s.length; i += 2) b.push(parseInt(s.slice(i, i + 2), 16));
  return b;
}

/** Primeira resposta positiva de um serviço (modo + 0x40) para o pedido. Devolve os bytes depois de "4x pid". */
export function positive(lines, mode, pid = null) {
  const sid = (mode + 0x40) & 0xff;
  for (const r of responses(lines)) {
    if (r[0] !== sid) continue;
    if (pid === null) return r.slice(1);
    if (r[1] === pid) return r.slice(2);
  }
  return null;
}

/** Bitmask de PIDs suportados (0100/0120/...): devolve {suportados:Set<number>, proximo:boolean}. */
export function supportMask(data, base) {
  const set = new Set();
  if (!data || data.length < 4) return { suportados: set, proximo: false };
  for (let i = 0; i < 32; i++) if (data[i >> 3] & (0x80 >> (i & 7))) set.add(base + i + 1);
  return { suportados: set, proximo: set.has(base + 0x20) };
}

export function decodeDtcs(bytes) {
  const out = [], L = ["P", "C", "B", "U"];
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const a = bytes[i], b = bytes[i + 1];
    if (a === 0 && b === 0) continue;
    out.push(`${L[a >> 6]}${(a >> 4) & 3}${(a & 0xf).toString(16)}${b.toString(16).padStart(2, "0")}`.toUpperCase());
  }
  return out;
}

export function printable(bytes) {
  return bytes.map((x) => (x >= 0x20 && x < 0x7f ? String.fromCharCode(x) : " ")).join("").replace(/\s+/g, " ").trim();
}

export function asciiRuns(bytes) {
  const s = bytes.map((x) => (x >= 0x20 && x < 0x7f ? String.fromCharCode(x) : "\0")).join("");
  return (s.match(/[\x20-\x7e]{3,}/g) || []).map((x) => x.trim()).filter(Boolean).join(" | ");
}

/** Texto de uma resposta do modo 09 (nome da ECU, VIN): junta as respostas e tira "49 pid" e o contador. */
export function mode9Text(lines, pid) {
  let chunks = [];
  for (const r of responses(lines)) {
    if (r[0] !== 0x49 || r[1] !== pid) continue;
    let c = r.slice(2);
    if (c.length && c[0] < 0x20) c = c.slice(1);
    chunks = chunks.concat(c);
  }
  return printable(chunks);
}
