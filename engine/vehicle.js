import { WMI, CORES, ANO_CHARS } from "./data.js";
import { JsonStore } from "./util.js";

export function anoDoVin(vin, ate = 2030) {
  if (vin.length !== 17 || !ANO_CHARS.includes(vin[9])) return null;
  const base = 1980 + ANO_CHARS.indexOf(vin[9]);
  return Math.max(...[base, base + 30].filter((y) => y <= ate));
}

export function descobrir(ecu, conectado, simulado, manual = null) {
  ecu = ecu || {};
  if (simulado) {
    return { status: "simulado", marca: "Fiat", modelo: "Palio 1.0 Fire Economy", ano: 2011, cor: CORES.Fiat,
             fonte: "simulação", nota: "Carro fictício da simulação.", manual };
  }
  if (!conectado) return { status: "desconectado", manual };
  const vin = (ecu.vin || "").trim().toUpperCase();
  let marca = vin.length >= 3 ? WMI[vin.slice(0, 3)] || null : null;
  const modeloEcu = ecu.modelo || "";
  let familia = null;
  if (modeloEcu === "IAW 4GF" || modeloEcu === "IAW 4DF") {
    familia = "Motor Fiat Fire (ex.: Palio, Uno, Siena)";
    marca = marca || "Fiat";
  }
  const fonte = marca ? (vin && WMI[vin.slice(0, 3)] ? "VIN" : "modelo da central") : null;
  const nota = [];
  if (!marca) nota.push("Não consegui descobrir a marca (sem VIN e com central desconhecida).");
  else if (fonte === "modelo da central") nota.push("Marca deduzida só pelo modelo da central: confirme.");
  nota.push("O OBD-II não informa o nome do modelo; digite o seu abaixo se quiser.");
  return { status: marca ? "ok" : "desconhecido", marca, modelo: null, familia, ano: vin ? anoDoVin(vin) : null,
           vin: vin || null, ecu: modeloEcu || null, cor: CORES[marca || ""] || "#55657a", fonte,
           nota: nota.join(" "), manual };
}

export function chave(ecu, marca, simulado) {
  if (simulado) return "simulado";
  ecu = ecu || {};
  const vin = (ecu.vin || "").trim().toUpperCase();
  if (vin.length === 17) return vin;
  const partes = [(marca || "").toLowerCase(), (ecu.modelo || "").toLowerCase().replace(/ /g, "")].filter(Boolean);
  return partes.join("-") || "sem-identificacao";
}

export class VehicleStore {
  constructor() {
    this.store = new JsonStore("veiculo");
    const raw = this.store.load({});
    this.garagem = raw && typeof raw.garagem === "object" && raw.garagem ? raw.garagem : {};
  }
  get(key) { return this.garagem[key] || {}; }
  set(key, nome = null, perfil = null) {
    const r = (this.garagem[key] ||= {});
    if (nome !== null) r.nome = String(nome).trim().slice(0, 60) || null;
    if (perfil !== null) r.perfil = perfil || null;
    this.store.save({ garagem: this.garagem });
    return r;
  }
}
