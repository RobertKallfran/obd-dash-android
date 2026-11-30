import { PROFILES, POR_MARCA } from "./data.js";
import { clone } from "./util.js";

export { PROFILES };
export const DEFAULT_ID = "generico";

export function publicProfile(pid) {
  const id = PROFILES[pid] ? pid : DEFAULT_ID, p = PROFILES[id];
  return { id, nome: p.nome, cilindrada_l: p.cil, cilindros: p.cilindros, ve: p.ve, nota: p.nota ?? null };
}
export const lista = () => Object.keys(PROFILES).map(publicProfile);

export function suggest(ecu, marca) {
  if (ecu && ecu.familia_ok === true) return ["fiat_fire_1_0", "família da central (IAW 4GF/4DF)"];
  if (marca && POR_MARCA[marca]) return [POR_MARCA[marca], `marca (${marca})`];
  return [DEFAULT_ID, "padrão: marca ou motor não identificados"];
}

export function cfgDefaults(pid, base) {
  const p = PROFILES[pid] || PROFILES[DEFAULT_ID], cfg = clone(base);
  cfg.cilindrada_l = p.cil; cfg.ve = p.ve;
  cfg.ref = {};
  for (const [c, v] of Object.entries(p.ref)) cfg.ref[c] = { cidade: v[0], estrada: v[1] };
  return cfg;
}
