/** Simulador: um Palio 1.0 Fire fictício que acelera, freia e esquenta. Porta do Simulator do Python (50 sinais). */
import { gauss, nowIso } from "./util.js";
import { decodeReadiness } from "./readiness.js";

const CYCLE = [[6, 0], [8, 35], [6, 35], [8, 60], [6, 60], [6, 25], [6, 0], [4, 0], [10, 90], [8, 90], [8, 40], [8, 0]];
const RATIO = [[15, 120], [30, 75], [50, 52], [75, 40], [999, 31]];
const FUEL_E = { gasolina: 0.27, mistura: 0.6, etanol: 1.0 };
const ADAPT_TAU = 120.0;
const r = (x, n = 0) => { const k = 10 ** n; return Math.round(x * k) / k; };
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

export class Simulator {
  constructor() { this.name = "simulador"; this.conn = true; this.reset(); }
  reset() {
    this.t0 = this._last = Date.now() / 1000;
    this.speed = 0; this.coolant = 38; this._e = null; this._shift = 0; this._shiftT = this.t0;
    this.engineOn = true; this._dist = 0; this._ready0 = this.t0;
    this._dtcs = [["P0171", "Mistura pobre (banco 1)"], ["P0420", "Eficiência do catalisador abaixo do limite (banco 1)"]];
  }
  async connect() { this.reset(); }
  async close() {}
  setFuel(tipo) {
    const nw = FUEL_E[tipo || ""], now = Date.now() / 1000;
    if (nw !== undefined && this._e !== null && nw !== this._e) { this._shift = this._adapt(now) + (nw - this._e) * 34; this._shiftT = now; }
    this._e = nw === undefined ? null : nw;
  }
  setEngine(on) { this.engineOn = !!on; if (!on) this.speed = 0; }
  _adapt(now) { return this._shift * Math.exp(-(now - this._shiftT) / ADAPT_TAU); }
  async identifyEcu() {
    return { modelo: "IAW 4GF", familia_ok: true, id_ascii: "IAW 4GF", vin: null, fonte: "1A 80", protocolo: "ISO 14230-4 (KWP FAST)",
             avisos: ["A central não respondeu 09 0A / 09 02; usei KWP2000 (1A 80)."], bruto: {}, id_hex: "00 12 49 41 57 20 34 47 46 00 07 0C 01",
             quando: nowIso(), simulado: true };
  }
  info() { return { protocol: "Simulado", port: "-", supported: Object.entries(this._calc()).filter(([, v]) => v !== null).map(([k]) => k) }; }
  _target(t) {
    let tot = 0; for (const [d] of CYCLE) tot += d;
    t %= tot;
    for (const [d, tg] of CYCLE) { if (t < d) return tg; t -= d; }
    return 0;
  }
  async readRpm() { return (await this.read()).rpm; }
  async readSpeed() { return (await this.read()).speed; }
  async read() { return this._calc(); }

  _calc() {
    const now = Date.now() / 1000, dt = Math.min(Math.max(now - this._last, 0), 0.5);
    this._last = now;
    const t = now - this.t0, g = gauss;
    const diff = this._target(t) - this.speed;
    const accel = clamp(diff * 0.6, -9, 5);
    this.speed = Math.max(0, this.speed + accel * dt);
    this.coolant += (90 - this.coolant) * dt / 70;
    const idle = 820 + Math.max(0, 70 - this.coolant) * 9;
    const ratio = RATIO.find(([lim]) => this.speed < lim)[1];
    const rpm = Math.max(idle, this.speed * ratio) + g(0, 12);
    let throttle = this.speed < 1 ? 0 : 6 + this.speed * 0.12 + Math.max(accel, 0) * 4.5;
    throttle = clamp(throttle + g(0, 0.4), 0, 100);
    const load = Math.min(100, 20 + throttle * 0.65 + g(0, 0.8));
    const o2 = clamp(0.45 + 0.4 * Math.sin(t * 5) + g(0, 0.03), 0.05, 1.1);
    const adapt = this._adapt(now);
    const stft = clamp(3 * Math.sin(t * 0.8) + adapt * 0.45 + g(0, 0.5), -25, 25);
    const ltft = clamp(2.3 + adapt * 0.55 + g(0, 0.05), -25, 25);
    this._dist += this.speed / 3600 * dt;
    const dist = this._dist;
    const out = {
      rpm: r(rpm), speed: r(this.speed), coolant: r(this.coolant), throttle: r(throttle, 1), load: r(load, 1),
      abs_load: r(load * 0.92 + g(0, 0.5), 1), rel_throttle: r(Math.max(0, throttle * 0.97 - 1 + g(0, 0.3)), 1),
      cmd_throttle: r(throttle, 1), pedal_d: r(Math.min(100, throttle * 0.8 + g(0, 0.3)), 1), pedal_e: r(Math.min(100, throttle * 0.8 + g(0, 0.3)), 1),
      map: r(32 + load * 0.7 + g(0, 0.6)), maf: null, intake: r(33 + g(0, 0.3)), baro: 101, timing: r(8 + load * 0.3 + g(0, 0.3), 1),
      oil_temp: r(this.coolant - 6 + Math.min(6, t / 60) + g(0, 0.3)), torque_pct: r(Math.max(0, load * 0.8 - 4 + g(0, 0.5))),
      egr: null, egr_err: null, fuel_level: r(Math.max(5, 62 - t / 3600 * 8)), fuel_pressure: null, fuel_rail: null, fuel_rail_abs: null,
      ethanol: null, fuel_rate: null, evap_purge: r(Math.min(100, 5 + load * 0.35 + g(0, 0.6))),
      evap_vp: r(-300 + 60 * Math.sin(t * 0.2) + g(0, 6)), stft: r(stft, 1), ltft: r(ltft, 1), stft2: null, ltft2: null,
      eqratio: r(1 + g(0, 0.004), 2), o2: r(o2, 2), o2_b1s2: r(clamp(0.72 + g(0, 0.02), 0.55, 0.9), 2),
      o2_b2s1: null, o2_b2s2: null, wb_lambda: null, wb_lambda_b2: null,
      cat_b1s1: r(Math.min(620, 260 + (this.coolant - 38) * 4.5 + load * 1.2 + g(0, 1.5))),
      cat_b1s2: r(Math.min(560, 230 + (this.coolant - 38) * 4.0 + load * 0.8 + g(0, 1.5))),
      cat_b2s1: null, cat_b2s2: null, voltage: r((rpm > 700 ? 14.1 : 12.4) + g(0, 0.04), 1), ambient: r(29 + g(0, 0.2)),
      runtime: r(t), warmups: 18, dist_mil: 12 + r(dist), time_mil: 35 + r(t / 60), dist_clr: 148 + r(dist), time_clr: 410 + r(t / 60),
    };
    if (!this.engineOn) {
      Object.assign(out, { rpm: 0, speed: 0, throttle: 0, load: 0, abs_load: 0, rel_throttle: 0, cmd_throttle: 0, pedal_d: 0, pedal_e: 0,
        map: 98, timing: null, torque_pct: 0, stft: null, ltft: null, o2: null, o2_b1s2: null, eqratio: null, evap_purge: 0,
        voltage: r(12.4 + g(0, 0.04), 1) });
    }
    return out;
  }

  async readiness() {
    const t = Date.now() / 1000 - this._ready0;
    const cInc = t < 150 ? 0x01 : 0, eInc = t < 300 ? 0x04 : 0;
    const mil = this._dtcs.length ? 0x80 : 0;
    return decodeReadiness([mil | this._dtcs.length, 0x07, 0x01 | 0x04 | 0x20 | 0x40 | 0x80, cInc | eInc]);
  }
  async readDtcs() { return { dtcs: this._dtcs.map(([code, desc]) => ({ code, desc })), mil: this._dtcs.length > 0, count: this._dtcs.length }; }
  async clearDtcs() { this._dtcs = []; this._ready0 = Date.now() / 1000; return true; }
}
