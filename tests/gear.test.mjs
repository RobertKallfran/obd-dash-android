import test from "node:test"; import assert from "node:assert/strict";
import { GearEstimator, rpmColor } from "../engine/gear.js";

// carro de teste com relações próximas das típicas
const R = [112, 62, 40, 30, 24];
function drive(est, seq) { // seq: [marcha, velocidade] a cada 250 ms; marcha 0 = embreagem (rpm livre)
  let t = 1000, out = [], prevRpm = 0;
  for (const [g, v] of seq) {
    const rpm = g ? R[g - 1] * v * (1 + (Math.random() - .5) * 0.02) : Math.max(900, prevRpm - 700);
    prevRpm = rpm; out.push(est.update(rpm, v, t)); t += 250;
  }
  return out;
}
test("identifica a marcha em regime", () => {
  const e = new GearEstimator();
  const o = drive(e, [[1, 12], [1, 14], [1, 16], [1, 18], [2, 30], [2, 32], [2, 34], [2, 36]]);
  assert.equal(o[3].gear, 1); assert.equal(o[7].gear, 2);
});
test("pisca durante a troca e confirma a nova marcha", () => {
  const e = new GearEstimator();
  const seq = [...Array(5).fill([2, 40]), [0, 40], [0, 40], ...Array(5).fill([3, 41])];
  const o = drive(e, seq);
  assert.ok(o.slice(5, 8).some((x) => x.shifting), "deveria marcar troca");
  assert.equal(o.at(-1).gear, 3);
});
test("parado ou rápido demais = sem marcha", () => {
  const e = new GearEstimator();
  assert.equal(e.update(850, 0).gear, null); assert.equal(e.update(0, 0).gear, null);
});
test("calibração manual vira a nova referência", () => {
  const e = new GearEstimator();
  assert.ok(e.setGear(4, 3000, 100)); // 30 rpm por km/h
  const o = e.update(3000, 100, 5000);
  assert.equal(o.gear, 4);
});
test("sugestão de subir marcha e cores por faixa", () => {
  const e = new GearEstimator(); let o;
  for (let i = 0; i < 6; i++) o = e.update(R[1] * 70, 70, 1000 + i * 250); // 2ª a 70 km/h = 4340 rpm
  assert.equal(o.gear, 2); assert.equal(o.hint, "up");
  assert.notEqual(rpmColor(2000), rpmColor(5000)); assert.notEqual(rpmColor(800), rpmColor(2000));
});
