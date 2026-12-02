/** Carro real: ELM327 por Bluetooth. Mesma interface do simulador. */
import { SIGNALS } from "./data.js";
import { PIDS, decode, adapterError, noData, positive, supportMask, decodeDtcs, responses, mode9Text, asciiRuns, printable } from "./obd.js";
import { decodeReadiness } from "./readiness.js";
import { ElmLink, ElmError } from "./elm.js";
import { nowIso, sleep } from "./util.js";

const FAST = ["rpm", "speed", "throttle"];
const HUD = ["rpm", "speed"];           // modo HUD: só o que precisa de resposta rápida a cada ciclo
const HUD_SLOW = ["coolant", "voltage"]; // e estes revezam, um por ciclo
const IAW = /IAW\s*([0-9A-Z]{2,4})/i;

export class RealSource {
  constructor(transport, protocol = null) {
    this.name = "carro";
    this.t = transport; this.protocol = protocol; this.link = new ElmLink(transport);
    this.supported = []; this._fast = []; this._slow = []; this._i = 0;
    this._last = Object.fromEntries(Object.keys(SIGNALS).map((k) => [k, null]));
    this.conn = true; this.can = false; this.port = transport.address || "-";
  }

  async connect() {
    await this.t.open();
    await this.link.init(this.protocol);
    // a 1ª consulta dispara a busca automática de protocolo: pode levar vários segundos
    let sup = new Set(), base = 0, ok = false, lastErr = null;
    for (;;) {
      const hex = base.toString(16).padStart(2, "0").toUpperCase();
      const lines = await this.link.send(`01${hex}`, base === 0 ? 20000 : 6000);
      const err = adapterError(lines);
      const d = positive(lines, 1, base);
      if (!d) { lastErr = err; break; }
      ok = true;
      const m = supportMask(d, base);
      m.suportados.forEach((p) => sup.add(p));
      if (!m.proximo || base >= 0x60) break;
      base += 0x20;
    }
    if (!ok) {
      throw new ElmError((lastErr ? lastErr + " " : "") +
        "O adaptador respondeu, mas a central não. Gire a chave para ignição ligada (ou ligue o motor) e tente de novo.");
    }
    await this.link.describeProtocol();
    this.can = /CAN/i.test(this.link.protocolName);
    this.supported = Object.keys(SIGNALS).filter((k) => PIDS[k] && sup.has(PIDS[k].num));
    this._fast = FAST.filter((k) => this.supported.includes(k));
    this._slow = this.supported.filter((k) => !FAST.includes(k));
  }

  async close() { try { await this.t.close(); } catch { /* ok */ } }

  info() { return { protocol: this.link.protocolName, port: this.port, supported: [...this.supported] }; }

  async _query(k, timeout = 2500) {
    const p = PIDS[k];
    const lines = await this.link.send(`01${p.num.toString(16).padStart(2, "0").toUpperCase()}`, timeout);
    const d = positive(lines, 1, p.num);
    const v = d ? decode(k, d) : null;
    return v == null ? null : Math.round(v * 1000) / 1000;
  }

  async read() {
    if (!this.t.connected) throw new ElmError("Conexão com o adaptador perdida.");
    const hud = globalThis.__obdFocus === "hud";
    const fast = hud ? HUD.filter((k) => this.supported.includes(k)) : this._fast;
    for (const k of fast) this._last[k] = await this._query(k);
    // os demais revezam: no HUD, um por ciclo (rotação e velocidade atualizam ~3x mais rápido); fora dele, até ~0,3 s por ciclo
    const pool = hud ? HUD_SLOW.filter((k) => this.supported.includes(k)) : this._slow;
    const t0 = Date.now();
    for (let n = 0; n < pool.length; n++) {
      const k = pool[this._i++ % pool.length];
      this._last[k] = await this._query(k);
      if (hud || Date.now() - t0 > 300) break;
    }
    return { ...this._last };
  }

  async readiness() {
    const d = positive(await this.link.send("0101", 4000), 1, 1);
    if (!d || d.length < 4) throw new ElmError("A central não informou os monitores de prontidão (PID 01).");
    return decodeReadiness(d);
  }

  async readRpm() { return this._query("rpm"); }
  async readSpeed() { return this._query("speed"); }

  async readDtcs() {
    const lines = await this.link.send("03", 8000);
    const err = adapterError(lines);
    if (err) throw new ElmError(err);
    const bytes = [];
    for (const r of responses(lines)) {
      if (r[0] !== 0x43) continue;
      bytes.push(...(this.can ? r.slice(2) : r.slice(1)));
    }
    const codes = noData(lines) ? [] : decodeDtcs(bytes);
    const out = { dtcs: codes.map((c) => ({ code: c, desc: "" })), mil: null, count: null };
    try {
      const d = positive(await this.link.send("0101", 4000), 1, 1);
      if (d && d.length) { out.mil = !!(d[0] & 0x80); out.count = d[0] & 0x7f; }
    } catch { /* nem toda ECU responde */ }
    return out;
  }

  async clearDtcs() {
    const lines = await this.link.send("04", 8000);
    return responses(lines).some((r) => r[0] === 0x44);
  }

  /** Identificação: 09 0A, 09 02; se nada, KWP2000 (ATSP5, ATSH 81 10 F1, 1A 80). */
  async identifyEcu() {
    const info = { modelo: null, familia_ok: false, id_ascii: null, vin: null, fonte: null, protocolo: null,
                   avisos: [], bruto: {}, quando: nowIso() };
    const ask = async (cmd, wait) => { const l = await this.link.send(cmd, wait); info.bruto[cmd] = l; return l; };
    await this.link.send("ATSP0", 2000);
    const n = mode9Text(await ask("09 0A", 15000), 0x0a);
    if (n) { info.id_ascii = n; info.fonte = "09 0A"; }
    const v = mode9Text(await ask("09 02", 6000), 0x02).replace(/ /g, "");
    if (v) { info.vin = v; info.fonte ||= "09 02"; }
    if (!info.id_ascii && !info.vin) {
      info.avisos.push("A central não respondeu 09 0A / 09 02; usei KWP2000 (1A 80).");
      await this.link.send("ATSP5", 2000);
      await this.link.send("ATSH 81 10 F1", 2000);
      let l = await ask("1A 80", 8000);
      if (!positive(l, 0x1a)) { await ask("10 81", 6000); l = await ask("1A 80", 6000); }
      const d = positive(l, 0x1a);
      if (d && d[0] === 0x80 && d.length > 1) {
        const raw = d.slice(1);
        info.id_ascii = asciiRuns(raw) || printable(raw) || null;
        info.id_hex = raw.map((x) => x.toString(16).padStart(2, "0")).join(" ").toUpperCase();
        info.fonte = "1A 80";
      } else info.avisos.push("A central também não respondeu ao 1A 80.");
    }
    if (info.id_ascii) {
      const m = IAW.exec(info.id_ascii);
      if (m) {
        info.modelo = `IAW ${m[1].toUpperCase()}`;
        info.familia_ok = ["IAW 4GF", "IAW 4DF"].includes(info.modelo);
      } else info.avisos.push("Recebi o texto de identificação, mas não achei um código IAW nele.");
    }
    const dp = await this.link.send("ATDP", 2000);
    info.protocolo = dp.join(" ") || null;
    // volta ao modo normal de leitura (ATSH padrão e protocolo automático)
    await this.link.send("ATD", 2000).catch(() => {});
    for (const c of ["ATE0", "ATL0", "ATS0", "ATH0"]) await this.link.send(c, 2000);
    await this.link.send("ATSP0", 3000);
    await sleep(300);
    return info;
  }
}
