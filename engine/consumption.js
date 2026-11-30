import { DEFAULT_CFG, ETANOL } from "./data.js";
import { JsonStore, clone, rnd } from "./util.js";

export { DEFAULT_CFG };
const R_AR = 287.05, AFR_GASOLINA = 14.7, AFR_ETANOL = 9.0;
const NOME = { gasolina: "gasolina", etanol: "etanol", mistura: "mistura", nao_informado: "não informado" };

export function props(tipo) {
  const e = ETANOL[tipo] ?? ETANOL.gasolina;
  return { e, afr: AFR_GASOLINA * (1 - e) + AFR_ETANOL * e, rho: 0.745 + 0.044 * e };
}

export function validateConfig(patch, base) {
  const cfg = clone(base);
  const num = (v, lo, hi, nome) => {
    const x = typeof v === "string" && v.trim() === "" ? NaN : Number(v);
    if (Number.isNaN(x) || v === null || typeof v === "boolean") throw new Error(`${nome}: número inválido`);
    if (x < lo || x > hi) throw new Error(`${nome}: use um valor entre ${lo} e ${hi}`);
    return x;
  };
  const lims = { cilindrada_l: [0.5, 3.0, "Cilindrada (L)"], ve: [0.4, 1.1, "Eficiência volumétrica"],
                 fator: [0.3, 3.0, "Fator de calibração"], limite_estrada_kmh: [40, 120, "Limite de estrada (km/h)"] };
  for (const [k, [lo, hi, nome]] of Object.entries(lims)) if (k in patch) cfg[k] = num(patch[k], lo, hi, nome);
  if ("condicao" in patch) {
    if (!["auto", "cidade", "estrada"].includes(patch.condicao)) throw new Error("Condição deve ser auto, cidade ou estrada");
    cfg.condicao = patch.condicao;
  }
  if ("ref" in patch) {
    if (!patch.ref || typeof patch.ref !== "object") throw new Error("Referências inválidas");
    for (const [comb, conds] of Object.entries(patch.ref)) {
      if (!(comb in cfg.ref) || !conds || typeof conds !== "object") throw new Error(`Combustível desconhecido: ${comb}`);
      for (const [cond, v] of Object.entries(conds)) {
        if (cond !== "cidade" && cond !== "estrada") throw new Error(`Condição desconhecida: ${cond}`);
        cfg.ref[comb][cond] = num(v, 1, 40, `Consumo esperado (${comb}, ${cond}) em km/L`);
      }
    }
  }
  return cfg;
}

export function estimate(data, tipo, cfg) {
  const rpm = data.rpm;
  if (rpm == null) return { lh: null, origem: "sem_dados" };
  if (rpm < 400) return { lh: 0.0, origem: "parado" };
  const p = props(tipo || "gasolina");
  let air, origem;
  if (data.maf != null) { air = Number(data.maf); origem = "ecu"; }
  else {
    const mp = data.map;
    if (mp == null) return { lh: null, origem: "sem_dados" };
    const tk = (data.intake != null ? data.intake : 25.0) + 273.15;
    air = mp * 1000.0 * (cfg.cilindrada_l / 1000.0) * cfg.ve * (rpm / 120.0) / (R_AR * tk) * 1000.0;
    origem = "estimado";
  }
  const th = data.throttle;
  if (th != null && th < 3.0 && rpm > 1500) return { lh: 0.0, origem: "corte", ar_gs: air };
  let phi = data.eqratio;
  let phiSrc = phi != null && phi >= 0.5 && phi <= 2.0 ? "ecu" : "assumido";
  if (phiSrc === "assumido") phi = 1.0;
  const fuelGs = air / p.afr * phi * cfg.fator;
  return { lh: fuelGs * 3600.0 / (p.rho * 1000.0), origem, ar_gs: air, phi_src: phiSrc };
}

function status(value, expected) {
  if (value == null || !expected) return ["sem_dado", null];
  const ratio = value / expected, dev = Math.round((ratio - 1) * 100);
  return [ratio >= 0.95 ? "ok" : ratio >= 0.8 ? "atencao" : "ruim", dev];
}

export class Consumption {
  constructor() {
    this.SAVE_EVERY_S = 30;
    this.store = new JsonStore("consumo");
    let raw = this.store.load({});
    if (!raw || typeof raw !== "object") raw = {};
    try { this.cfg = validateConfig(raw.config || {}, DEFAULT_CFG); } catch { this.cfg = clone(DEFAULT_CFG); }
    this.modes = raw.modos && typeof raw.modos === "object" ? raw.modos : {};
    this.cfgs = raw.cfgs && typeof raw.cfgs === "object" ? raw.cfgs : {};
    this.key = typeof raw.chave === "string" ? raw.chave : null;
    this.pid = typeof raw.perfil === "string" ? raw.perfil : null;
    this.defaults = clone(DEFAULT_CFG);
    this._lastT = {}; this._ema = {}; this._dirty = false; this._lastSave = 0;
  }

  _mode(mode) {
    const m = (this.modes[mode] ||= {});
    const v = (m.viagem ||= {});
    for (const k of ["km", "l", "s"]) v[k] ??= 0.0;
    m.acumulado ||= {};
    return m;
  }
  save() {
    this.store.save({ config: this.cfg, modos: this.modes, cfgs: this.cfgs, chave: this.key, perfil: this.pid });
    this._dirty = false; this._lastSave = Date.now() / 1000;
  }
  flush() { if (this._dirty) this.save(); }
  forget(mode) { delete this._lastT[mode]; delete this._ema[mode]; this.flush(); }

  resetTrip(mode, acumulado = false) {
    const m = this._mode(mode);
    m.viagem = { km: 0.0, l: 0.0, s: 0.0 };
    if (acumulado) m.acumulado = {};
    this.save();
  }
  setConfig(patch) { this.cfg = validateConfig(patch, this.cfg); this.save(); return this.cfg; }

  useVehicle(key, pid, profileDefaults) {
    if (key === this.key && pid === this.pid) { this.defaults = clone(profileDefaults); return false; }
    if (this.key !== null) this.cfgs[this.key] = { perfil: this.pid, config: clone(this.cfg) };
    this.defaults = clone(profileDefaults);
    const saved = this.cfgs[key];
    if (saved && saved.perfil === pid) {
      try { this.cfg = validateConfig(saved.config || {}, this.defaults); } catch { this.cfg = clone(this.defaults); }
    } else {
      const keep = saved && saved.config ? saved.config.fator : null;
      this.cfg = clone(this.defaults);
      if (typeof keep === "number" && keep >= 0.3 && keep <= 3.0) this.cfg.fator = keep;
    }
    this.key = key; this.pid = pid;
    this._lastT = {}; this._ema = {};
    this.save();
    return true;
  }
  restoreDefaults() { this.cfg = clone(this.defaults); this.save(); return this.cfg; }

  update(mode, t, data, tipo) {
    const m = this._mode(mode);
    const last = this._lastT[mode];
    this._lastT[mode] = t;
    const dt = last === undefined ? 0.0 : Math.max(0.0, Math.min(t - last, 1.0));
    const est = estimate(data, tipo, this.cfg);
    const speed = data.speed, lh = est.lh;
    if (lh != null && speed != null && dt > 0) {
      const litros = lh * dt / 3600.0, km = speed * dt / 3600.0;
      const acc = (m.acumulado[tipo || "nao_informado"] ||= { km: 0.0, l: 0.0 });
      for (const b of [m.viagem, acc]) { b.l += litros; b.km += km; }
      if (est.origem !== "parado") m.viagem.s += dt;
      this._dirty = true;
    }
    const prev = this._ema[mode];
    if (lh == null) this._ema[mode] = null;
    else {
      const a = dt > 0 ? 1.0 - Math.exp(-dt / 2.0) : 1.0;
      this._ema[mode] = prev == null ? lh : prev + (lh - prev) * a;
    }
    if (this._dirty && Date.now() / 1000 - this._lastSave > this.SAVE_EVERY_S) this.save();
    return this.snapshot(mode, data, tipo, est);
  }

  snapshot(mode, data, tipo, est = null) {
    const cfg = this.cfg, m = this._mode(mode);
    est = est || estimate(data, tipo, cfg);
    const speed = data.speed, ema = this._ema[mode];
    let instKml = null;
    if (speed != null && speed >= 3 && ema != null && ema > 0.05) instKml = Math.min(speed / ema, 99.9);
    const condAuto = (speed || 0) >= cfg.limite_estrada_kmh ? "estrada" : "cidade";
    const cond = cfg.condicao === "auto" ? condAuto : cfg.condicao;
    const comb = tipo || "gasolina";
    const expected = cfg.ref[comb][cond];
    const v = m.viagem;
    const tripKml = v.l > 0.005 && v.km > 0.05 ? v.km / v.l : null;
    const acc = m.acumulado[tipo || "nao_informado"] || { km: 0.0, l: 0.0 };
    const accKml = acc.l > 0.005 && acc.km > 0.05 ? acc.km / acc.l : null;
    const accs = Object.values(m.acumulado);
    const totKm = accs.reduce((s, b) => s + b.km, 0), totL = accs.reduce((s, b) => s + b.l, 0);
    const totKml = totL > 0.005 && totKm > 0.05 ? totKm / totL : null;
    const [stI, dvI] = status((speed || 0) >= 10 ? instKml : null, expected);
    const [stT, dvT] = status(v.km >= 0.5 ? tripKml : null, expected);
    const avisos = [];
    if (est.origem === "estimado") avisos.push("Sem MAF: o fluxo de ar é estimado, então o consumo pode divergir do real. Calibre com um abastecimento até completar (veja Ajustes).");
    if (speed == null) avisos.push("Velocidade indisponível: não dá para calcular km/L nem as médias.");
    if (tipo == null) avisos.push("Combustível não informado: considerei gasolina.");
    return {
      inst: { kml: rnd(instKml, 1), lh: rnd(ema, 2), status: stI, desvio_pct: dvI, parado: speed != null && speed < 3, corte: est.origem === "corte" },
      viagem: { kml: rnd(tripKml, 1), km: rnd(v.km, 2), litros: rnd(v.l, 2), tempo_s: Math.round(v.s), status: stT, desvio_pct: dvT },
      acumulado: { kml: rnd(accKml, 1), km: rnd(acc.km, 1), litros: rnd(acc.l, 2), combustivel: tipo || "nao_informado",
                   total_kml: rnd(totKml, 1), total_km: rnd(totKm, 1) },
      esperado: { kml: expected, condicao: cond, auto: cfg.condicao === "auto", combustivel: comb, assumido: tipo == null },
      fontes: this._fontes(est, data, tipo), avisos,
    };
  }

  _fontes(est, data, tipo) {
    const cfg = this.cfg;
    const ar = {
      ecu: ["ECU", "Fluxo de ar lido direto do sensor MAF da ECU."],
      estimado: ["estimado", `Fluxo de ar ESTIMADO por MAP, rotação e temperatura do ar (cilindrada ${cfg.cilindrada_l} L, eficiência volumétrica ${cfg.ve}). Esta ECU não informa MAF.`],
      corte: ["estimado", "Corte de injeção estimado: pé fora do acelerador em rotação alta, consumo ≈ 0."],
      parado: ["ECU", "Motor desligado (rotação zero)."],
      sem_dados: ["indisponível", "Faltam rotação ou pressão do coletor para calcular."],
    }[est.origem];
    return [
      { item: "Fluxo de ar", origem: ar[0], texto: ar[1] },
      { item: "Velocidade e distância", origem: data.speed != null ? "ECU" : "indisponível", texto: "Velocidade lida direto da ECU; a distância é calculada somando velocidade × tempo." },
      { item: "Combustível (densidade e relação ar/combustível)", origem: tipo ? "informado" : "assumido",
        texto: tipo ? `Usei ${NOME[tipo]}, como informado no painel.` : "Combustível não informado: assumi gasolina." },
      { item: "Mistura pedida pela ECU (φ)", origem: est.phi_src === "ecu" ? "ECU" : "assumido",
        texto: est.phi_src === "ecu" ? "Equivalência comandada lida da ECU." : "A ECU não informa; assumi mistura ideal (φ = 1)." },
      { item: "Consumo (L/h e km/L)", origem: "calculado", texto: "Calculado a partir dos itens acima; a ECU deste carro não informa consumo pronto." },
      { item: "Correções STFT e LTFT", origem: data.stft != null ? "ECU" : "indisponível",
        texto: "Lidas direto da ECU. Não entram na conta: em malha fechada a ECU já mira a mistura ideal." },
      { item: "Nível e pressão de combustível", origem: (data.fuel_level != null || data.fuel_pressure != null) ? "ECU" : "indisponível",
        texto: "Mostrados nos cartões quando a ECU informa; muitos carros dessa época não informam." },
    ];
  }
}
