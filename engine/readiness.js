/** Monitores de prontidão (modo 01, PID 01). Mesma lógica de backend/readiness.py. */
const CONTINUOS = [["misfire", "Falha de ignição"], ["fuel", "Sistema de combustível"], ["comp", "Componentes abrangentes"]];
const SPARK = ["Catalisador", "Catalisador aquecido", "Sistema evaporativo (EVAP)", "Ar secundário", "Ar-condicionado",
  "Sonda lambda", "Aquecedor da sonda lambda", "EGR / variador de válvulas"];
const DIESEL = ["Catalisador NMHC", "Pós-tratamento NOx/SCR", null, "Pressão do turbo", null, "Sensor dos gases de escape",
  "Filtro de partículas (DPF)", "EGR / variador de válvulas"];

export function decodeReadiness(data) {
  if (data.length < 4) throw new Error("resposta curta demais");
  const [a, b, c, d] = data, diesel = !!(b & 0x08), mons = [];
  CONTINUOS.forEach(([id, nome], i) => {
    if (b & (1 << i)) mons.push({ id, nome, continuo: true, completo: !(b & (1 << (4 + i))) });
  });
  (diesel ? DIESEL : SPARK).forEach((nome, i) => {
    if (nome && (c & (1 << i))) mons.push({ id: `nc${i}`, nome, continuo: false, completo: !(d & (1 << i)) });
  });
  const inc = mons.filter((m) => !m.completo).map((m) => m.nome);
  return { mil: !!(a & 0x80), dtc_count: a & 0x7f, tipo: diesel ? "diesel" : "gasolina/etanol", monitores: mons, incompletos: inc, pronto: !inc.length };
}
