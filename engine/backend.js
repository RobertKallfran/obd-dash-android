/** "Servidor virtual" do app: a mesma API do back-end Python, só que dentro do celular. */
import { SIGNALS, SIGNAL_INFO, GRUPOS, DTC_COMMON, DTC_CATEGORY, DEFAULT_CFG } from "./data.js";
import { Simulator } from "./sim.js";
import { RealSource } from "./real.js";
import { BtTransport, scanDevices } from "./bt.js";
import { Consumption } from "./consumption.js";
import * as profiles from "./profiles.js";
import { VehicleStore, descobrir, chave } from "./vehicle.js";
import { HttpError, JsonStore, nowIso, sleep } from "./util.js";

export const APP_VERSION = "2.4.0-android";
const FUELS = ["gasolina", "etanol", "mistura"];
const ADAPT_WINDOW_S = 1200, RECENT_S = 120;

class Mutex {
  constructor() { this.p = Promise.resolve(); this.locked = false; }
  run(fn) {
    const res = this.p.then(async () => { this.locked = true; try { return await fn(); } finally { this.locked = false; } });
    this.p = res.catch(() => {});
    return res;
  }
}

export function lookupDtc(code) {
  code = (code || "").toUpperCase();
  const c = DTC_COMMON[code];
  if (c) return { nome: c.nome, explicacao: c.explicacao, causas: c.causas };
  const cat = DTC_CATEGORY[code[0]] || "Categoria desconhecida";
  if (code.length >= 2 && "1368".includes(code[1])) {
    return { nome: `${cat}: código específico do fabricante`,
             explicacao: "Este código foi definido pela montadora, não pelo padrão geral OBD-II, então o significado exato depende do modelo.",
             causas: "Consulte o manual de serviço do fabricante do seu modelo." };
  }
  return { nome: `${cat}: descrição não disponível`,
           explicacao: "Código válido do padrão geral, mas ainda sem explicação cadastrada neste painel.",
           causas: "Pesquise o código pela montadora ou em um manual de serviço." };
}
const enrich = (res) => { for (const d of res.dtcs) { const i = lookupDtc(d.code); d.desc_pt = i.nome; d.explicacao = i.explicacao; d.causas = i.causas; } return res; };

class DtcHistory {
  constructor() { this.store = new JsonStore("dtc_historico"); const v = this.store.load([]); this.items = Array.isArray(v) ? v : []; }
  _save() { this.items = this.items.slice(-1000); this.store.save(this.items); }
  _open(mode) { const o = {}; for (const e of this.items) if (e.modo === mode && !e.resolvido_em) o[e.code] = e; return o; }
  sync(mode, dtcs) {
    const now = nowIso(), open = this._open(mode), seen = new Set();
    for (const d of dtcs) {
      seen.add(d.code);
      const ep = open[d.code];
      if (ep) ep.ultima_leitura = now;
      else {
        const antes = this.items.filter((e) => e.modo === mode && e.code === d.code).map((e) => e.primeira_vez || e.visto_em).sort();
        this.items.push({ primeira_vez: antes[0] || now, id: Math.random().toString(16).slice(2, 10), modo: mode, code: d.code,
          nome: d.desc_pt, explicacao: d.explicacao, causas: d.causas, visto_em: now, ultima_leitura: now, resolvido_em: null, motivo: null });
      }
    }
    for (const [code, ep] of Object.entries(open)) if (!seen.has(code)) { ep.resolvido_em = now; ep.motivo = "não apareceu mais na leitura"; }
    this._save();
  }
  closeAll(mode, motivo) { const now = nowIso(); for (const ep of Object.values(this._open(mode))) { ep.resolvido_em = now; ep.motivo = motivo; } this._save(); }
  clearMode(mode) { this.items = this.items.filter((e) => e.modo !== mode); this._save(); }
  listing() {
    const first = {};
    for (const e of this.items) { const k = e.modo + "|" + e.code, t = e.primeira_vez || e.visto_em; if (!first[k] || t < first[k]) first[k] = t; }
    return this.items.map((e) => ({ ...e, primeira_vez: first[e.modo + "|" + e.code] })).sort((a, b) => (a.visto_em < b.visto_em ? 1 : -1));
  }
}

class FuelStore {
  constructor() { this.store = new JsonStore("combustivel"); const d = this.store.load({}); this.data = d && typeof d === "object" ? d : {}; this._dirty = false; this._last = 0; }
  _slot(mode) {
    const s = (this.data[mode] ||= {});
    s.tipo ??= null; s.desde ??= null; s.anterior ??= null; s.motor_s ??= 0; s.historico ||= [];
    return s;
  }
  current(mode) { return this._slot(mode).tipo; }
  pub(mode) {
    const s = this._slot(mode);
    return { tipo: s.tipo, desde: s.desde, anterior: s.anterior, motor_s: Math.round(s.motor_s), janela_s: ADAPT_WINDOW_S, historico: s.historico.slice(-10).reverse() };
  }
  set(mode, tipo) {
    const s = this._slot(mode);
    if (tipo === s.tipo) return false;
    s.anterior = s.tipo; s.tipo = tipo; s.desde = nowIso(); s.motor_s = 0;
    s.historico = [...s.historico, { tipo, em: s.desde }].slice(-50);
    this.save(); return true;
  }
  tick(mode, dt) {
    const s = this._slot(mode);
    if (s.tipo == null) return;
    s.motor_s += dt; this._dirty = true;
    if (Date.now() / 1000 - this._last > 30) this.save();
  }
  save() { this.store.save(this.data); this._dirty = false; this._last = Date.now() / 1000; }
  flush() { if (this._dirty) this.save(); }
}

/** `platform`: {saveLog(name,text), listLogs(), readLog(name), keepAwake(on)}; o app injeta a versão Android. */
export class Manager {
  constructor(platform = {}) {
    this.platform = { saveLog: async () => {}, listLogs: async () => [], readLog: async () => null, keepAwake: () => {}, ...platform };
    this.source = null; this.mode = "sim"; this.connected = false; this.error = null; this.info = {};
    this.clients = new Set(); this.io = new Mutex(); this.interval = 0.2;
    this.log = null; this.recent = []; this.lastDtc = null; this._tickT = null; this.ecu = null; this.ecuBusy = false;
    this.history = new DtcHistory(); this.fuel = new FuelStore(); this.cons = new Consumption(); this.vehicle = new VehicleStore();
    this.running = false;
  }

  stateFrame() {
    return { type: "state", mode: this.mode, connected: this.connected, error: this.error, logging: !!this.log, log_file: this.log?.name || null,
      signals: SIGNALS, groups: GRUPOS, info: SIGNAL_INFO, fuel: this.fuel.pub(this.mode), ecu: this.ecuPublic(), vehicle: this.vehiclePublic(),
      actuators: { habilitado: false, itens: [], verificado: false, liberado: false, motivo: "Testes de atuador não existem na versão para celular." },
      supported: this.info.supported || [], protocol: this.info.protocol || "-", port: this.info.port || "-" };
  }
  vehicleKey() { const i = descobrir(this.ecu, this.connected, this.mode === "sim"); return chave(this.connected ? this.ecu : null, i.marca, this.mode === "sim"); }
  profileChoice() {
    const key = this.vehicleKey(), info = descobrir(this.ecu, this.connected, this.mode === "sim");
    const [sug, why] = this.mode === "sim" ? ["fiat_fire_1_0", "simulação"] : profiles.suggest(this.connected ? this.ecu : null, info.marca);
    const esc = this.vehicle.get(key).perfil;
    return esc && profiles.PROFILES[esc] ? [esc, "escolhido por você", key] : [sug, `sugerido: ${why}`, key];
  }
  consKey() { return `${this.mode}:${this.vehicleKey()}`; }
  syncProfile() { const [pid, , key] = this.profileChoice(); this.cons.useVehicle(key, pid, profiles.cfgDefaults(pid, DEFAULT_CFG)); }
  vehiclePublic() {
    const [pid, origem, key] = this.profileChoice(), rec = this.vehicle.get(key);
    const v = descobrir(this.ecu, this.connected, this.mode === "sim", rec.nome);
    const saved = Object.entries(this.vehicle.garagem).filter(([k]) => k !== "simulado").map(([k, r]) => ({ chave: k, nome: r.nome, perfil: r.perfil }));
    return { ...v, chave: key, perfil: profiles.publicProfile(pid), perfil_origem: origem, perfis: profiles.lista(), garagem: saved };
  }
  ecuPublic() {
    if (!this.connected) return { status: "desconectado" };
    if (this.ecuBusy) return { status: "identificando" };
    const e = this.ecu || {};
    return { status: e.modelo || e.id_ascii || e.vin ? "ok" : "desconhecida", ...e };
  }

  async identifyLocked(src) {
    this.ecuBusy = true;
    try { this.ecu = await src.identifyEcu(); }
    catch (e) { this.ecu = { erro: e.message || String(e), avisos: ["Não consegui identificar a central: " + (e.message || e)] }; }
    finally { this.ecuBusy = false; }
  }
  broadcast(frame) { for (const c of [...this.clients]) { try { c(frame); } catch { this.clients.delete(c); } } }
  pushState() { this.broadcast(this.stateFrame()); }

  async _closeLocked() {
    await this.stopLog(); this.recent = []; this.lastDtc = null; this._tickT = null; this.ecu = null;
    this.fuel.flush(); this.cons.forget(this.consKey());
    if (this.source) { try { await this.source.close(); } catch { /* ok */ } }
    this.source = null; this.connected = false; this.info = {};
  }

  async connect(body = {}) {
    const mode = body.mode || "sim";
    await this.io.run(async () => {
      await this._closeLocked();
      this.mode = mode; this.error = null;
      try {
        let src;
        if (mode === "sim") src = new Simulator();
        else {
          if (!body.port) throw new Error("Escolha o adaptador na lista (toque em Atualizar para procurar os dispositivos Bluetooth).");
          src = new RealSource(new BtTransport(body.port), body.protocol || null);
        }
        await src.connect();
        if (src.setFuel) src.setFuel(this.fuel.current(mode));
        await this.identifyLocked(src);
        if (src.conn === null) throw new Error(src._broken || "conexão com o adaptador perdida");
        this.info = src.info(); this.source = src; this.connected = true;
        this.platform.keepAwake(true);
      } catch (e) {
        this.error = e.message || String(e);
        this.platform.keepAwake(false);
      }
    });
    this.pushState();
  }
  async disconnect() { await this.io.run(() => this._closeLocked()); this.platform.keepAwake(false); this.pushState(); }

  // ---- gravação CSV (guardada no armazenamento do app) ----
  logKeys() { const sup = this.info.supported || []; const k = Object.keys(SIGNALS).filter((x) => sup.includes(x)); return k.length ? k : Object.keys(SIGNALS); }
  async startLog() {
    if (this.log) return this.log.name;
    const d = new Date(), p = (n) => String(n).padStart(2, "0");
    const name = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${this.mode}.csv`;
    const keys = this.logKeys();
    this.log = { name, keys, t0: Date.now() / 1000, lastSave: 0, rows: [["hora", "tempo_s", ...keys.map((k) => `${SIGNALS[k].label} (${SIGNALS[k].unit})`), "Combustível"].join(";")] };
    await this._saveLog();
    return name;
  }
  async _saveLog() { if (this.log) { this.log.lastSave = Date.now(); await this.platform.saveLog(this.log.name, "﻿" + this.log.rows.join("\r\n") + "\r\n"); } }
  async stopLog() { if (this.log) { try { await this._saveLog(); } catch { /* ok */ } this.log = null; } }
  writeLog(data) {
    const L = this.log; if (!L) return;
    const now = new Date(), p = (n, w = 2) => String(n).padStart(w, "0");
    const hora = `${p(now.getDate())}/${p(now.getMonth() + 1)}/${now.getFullYear()} ${p(now.getHours())}:${p(now.getMinutes())}:${p(now.getSeconds())},${p(now.getMilliseconds(), 3)}`;
    const cell = (v) => (v == null ? "" : String(v).replace(".", ","));
    L.rows.push([hora, cell(Math.round((Date.now() / 1000 - L.t0) * 1000) / 1000), ...L.keys.map((k) => cell(data[k])), this.fuel.current(this.mode) || ""].join(";"));
    if (Date.now() - L.lastSave > 15000) this._saveLog().catch(() => {});
  }

  // ---- laço de leitura ----
  start() { if (!this.running) { this.running = true; this._loop(); } }
  stop() { this.running = false; }
  async _loop() {
    while (this.running) {
      const src = this.source;
      if (!src || !this.connected) { await sleep(200); continue; }
      const t0 = Date.now() / 1000;
      let data;
      try {
        data = await this.io.run(async () => (this.source === src ? src.read() : undefined));
        if (data === undefined) continue;
      } catch (e) {
        this.connected = false; this.error = "Falha na leitura: " + (e.message || e);
        await this.stopLog(); this.platform.keepAwake(false); this.pushState(); continue;
      }
      const t = Date.now() / 1000;
      this.recent.push([t, data]);
      while (this.recent.length && t - this.recent[0][0] > RECENT_S) this.recent.shift();
      if (data.rpm && data.rpm > 400) this.fuel.tick(this.mode, Math.min(t - (this._tickT || t), 1.0));
      this._tickT = t;
      this.writeLog(data); this.syncProfile();
      const cons = this.cons.update(this.consKey(), t, data, this.fuel.current(this.mode));
      this.broadcast({ type: "data", t, data, cons });
      await sleep(Math.max(0, (this.interval - (Date.now() / 1000 - t0)) * 1000));
    }
  }
  addClient(cb) {
    this.clients.add(cb);
    cb(this.stateFrame());
    if (this.recent.length) cb({ type: "history", frames: this.recent.map(([t, d]) => ({ t, data: d })) });
    return () => this.clients.delete(cb);
  }
  async shutdown() { await this.io.run(() => this._closeLocked()); this.fuel.flush(); this.cons.flush(); }
}

/** Roteador: imita as rotas /api/* do FastAPI. Devolve o objeto JSON ou lança HttpError(status, detalhe). */
export function makeRouter(manager, { author = "", listPorts = scanDevices } = {}) {
  const m = manager;
  const need = () => { if (!m.connected || !m.source) throw new HttpError(409, "Não há conexão ativa."); };

  const routes = {
    "GET /api/access": async () => { throw new HttpError(403, "Esta tela só existe no computador."); },
    "GET /api/state": async () => m.stateFrame(),
    "GET /api/ports": async () => { try { return await listPorts(); } catch (e) { throw new HttpError(502, e.message || "Não consegui procurar dispositivos Bluetooth."); } },
    "POST /api/connect": async (q, b) => {
      if (!["sim", "real"].includes(b.mode || "sim")) throw new HttpError(400, "mode deve ser 'sim' ou 'real'");
      await m.connect({ mode: b.mode || "sim", port: b.port || null, protocol: b.protocol || null });
      return m.stateFrame();
    },
    "POST /api/disconnect": async () => { await m.disconnect(); return m.stateFrame(); },
    "GET /api/version": async () => ({ versao: APP_VERSION }),
    "GET /api/about": async () => ({ autor: author || null, versao: APP_VERSION }),
    "GET /api/vehicle": async () => m.vehiclePublic(),
    "POST /api/vehicle": async (q, b) => {
      if (b.perfil && !profiles.PROFILES[b.perfil]) throw new HttpError(400, "Perfil desconhecido");
      m.vehicle.set(m.vehicleKey(), b.nome ?? null, b.perfil ?? null);
      m.syncProfile(); m.pushState();
      return m.vehiclePublic();
    },
    "GET /api/ecu-info": async () => ({ ...m.ecuPublic(), protocolo_ativo: m.info.protocol }),
    "POST /api/ecu-info/refresh": async () => {
      need();
      await m.io.run(async () => { m.ecuBusy = true; m.pushState(); m.ecuBusy = false; await m.identifyLocked(m.source); });
      m.pushState();
      return m.ecuPublic();
    },
    "POST /api/sim/engine": async (q, b) => {
      if (m.mode !== "sim" || !m.connected || !m.source?.setEngine) throw new HttpError(409, "Disponível só na simulação conectada.");
      m.source.setEngine(!!b.on); return { on: !!b.on };
    },
    "POST /api/actuator-test": async () => { throw new HttpError(400, "Testes de atuador não existem na versão para celular."); },
    "POST /api/actuator-test/stop": async () => ({ ok: true }),
    "GET /api/fuel": async () => m.fuel.pub(m.mode),
    "POST /api/fuel": async (q, b) => {
      if (!FUELS.includes(b.tipo)) throw new HttpError(400, "tipo deve ser gasolina, etanol ou mistura");
      const changed = m.fuel.set(m.mode, b.tipo);
      if (changed && m.source?.setFuel) m.source.setFuel(b.tipo);
      m.pushState();
      return m.fuel.pub(m.mode);
    },
    "GET /api/consumption": async () => {
      m.syncProfile();
      return { config: m.cons.cfg, defaults: m.cons.defaults, modo: m.mode, combustivel: m.fuel.current(m.mode),
               atual: m.cons.snapshot(m.consKey(), m.recent.length ? m.recent[m.recent.length - 1][1] : {}, m.fuel.current(m.mode)) };
    },
    "POST /api/consumption/config": async (q, b) => { try { return { config: m.cons.setConfig(b) }; } catch (e) { throw new HttpError(400, e.message); } },
    "POST /api/consumption/config/defaults": async () => ({ config: m.cons.restoreDefaults() }),
    "POST /api/consumption/reset": async (q) => { m.cons.resetTrip(m.consKey(), q.acumulado === "true"); return { ok: true }; },
    "GET /api/dtc": async () => {
      need();
      const res = enrich(await m.io.run(() => m.source.readDtcs()));
      m.history.sync(m.mode, res.dtcs);
      m.lastDtc = { ...res, lido_em: nowIso(), modo: m.mode };
      return res;
    },
    "GET /api/readiness": async () => {
      need();
      try { return await m.io.run(() => m.source.readiness()); } catch (e) { throw new HttpError(502, e.message || String(e)); }
    },
    "GET /api/dtc/last": async () => m.lastDtc || {},
    "GET /api/dtc/history": async () => m.history.listing(),
    "DELETE /api/dtc/history": async (q) => {
      if ((q.mode || "sim") !== "sim") throw new HttpError(400, "Só o histórico da simulação pode ser apagado.");
      m.history.clearMode("sim"); return { ok: true };
    },
    "POST /api/dtc/clear": async () => {
      need();
      let res, ok;
      await m.io.run(async () => {
        res = enrich(await m.source.readDtcs());
        m.history.sync(m.mode, res.dtcs);
        ok = await m.source.clearDtcs();
      });
      if (ok) { m.history.closeAll(m.mode, "apagado no painel"); m.lastDtc = null; }
      return { ok, salvos: res.dtcs.length };
    },
    "POST /api/log/start": async () => { need(); const file = await m.startLog(); m.pushState(); return { file }; },
    "POST /api/log/stop": async () => { await m.stopLog(); m.pushState(); return { ok: true }; },
    "GET /api/logs": async () => (await m.platform.listLogs()).sort().reverse(),
  };

  /** method, url ("/api/x?y=1"), corpo (texto JSON ou ""). Devolve {status, body}. */
  return async function handle(method, url, bodyText = "") {
    const u = new URL(url, "http://app.local"), key = `${method.toUpperCase()} ${u.pathname}`;
    const q = Object.fromEntries(u.searchParams);
    try {
      let b = {};
      if (bodyText) { try { b = JSON.parse(bodyText); } catch { throw new HttpError(400, "JSON inválido"); } }
      const fn = routes[key];
      if (!fn) throw new HttpError(404, "rota não encontrada: " + key);
      return { status: 200, body: await fn(q, b) };
    } catch (e) {
      if (e instanceof HttpError) return { status: e.status, body: { detail: e.detail } };
      return { status: 500, body: { detail: e.message || String(e) } };
    }
  };
}
