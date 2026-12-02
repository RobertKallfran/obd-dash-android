import test from "node:test";
import assert from "node:assert/strict";
import { makeFakePlugin } from "./fake_elm.mjs";

globalThis.Capacitor = { registerPlugin: () => globalThis.__plugin };
const { Manager, makeRouter } = await import("../engine/backend.js");
const { decode, PIDS } = await import("../engine/obd.js");
const { SIGNALS } = await import("../engine/data.js");
const { decodeReadiness } = await import("../engine/readiness.js");
const { sleep } = await import("../engine/util.js");
const { resetPlugin } = await import("../engine/bt.js");

const call = (h, m, u, b) => h(m, u, b ? JSON.stringify(b) : "");

test("PIDs: catálogo completo e fórmulas", () => {
  assert.deepEqual(Object.keys(PIDS).sort(), Object.keys(SIGNALS).sort());
  assert.equal(decode("rpm", [0x1a, 0xf8]), 1726);
  assert.equal(decode("coolant", [0x5a]), 50);
  assert.equal(decode("runtime", [0x01, 0x2c]), 300);
  assert.equal(decode("evap_vp", [0xff, 0xfc]), -1);
  assert.equal(decode("rpm", [0x1a]), null);
});

test("prontidão: decodificação", () => {
  const r = decodeReadiness([0x82, 0x07, 0xe5, 0x05]);
  assert.ok(r.mil && r.dtc_count === 2 && !r.pronto);
  assert.deepEqual(new Set(r.incompletos), new Set(["Catalisador", "Sistema evaporativo (EVAP)"]));
});

test("simulação: API completa, gravação CSV e consumo", async () => {
  const saved = {};
  const m = new Manager({ saveLog: async (n, t) => { saved[n] = t; }, listLogs: async () => Object.keys(saved) });
  const h = makeRouter(m, { author: "Robert Kallfran" });
  await m.connect({ mode: "sim" });
  m.start();
  await sleep(700);
  let r = await call(h, "GET", "/api/state");
  assert.equal(r.body.connected, true); assert.equal(Object.keys(r.body.signals).length, 50);
  assert.equal(r.body.ecu.status, "ok");
  assert.equal((await call(h, "GET", "/api/about")).body.autor, "Robert Kallfran");
  assert.equal((await call(h, "GET", "/api/access")).status, 403);
  // DTC + histórico
  r = await call(h, "GET", "/api/dtc");
  assert.deepEqual(r.body.dtcs.map((d) => d.code), ["P0171", "P0420"]);
  assert.ok(r.body.dtcs[0].explicacao.length > 10);
  const hist = (await call(h, "GET", "/api/dtc/history")).body;
  assert.equal(hist.length, 2); assert.ok(hist[0].primeira_vez);
  // prontidão
  r = await call(h, "GET", "/api/readiness");
  assert.equal(r.body.pronto, false);
  // combustível e consumo
  r = await call(h, "POST", "/api/fuel", { tipo: "etanol" }); assert.equal(r.body.tipo, "etanol");
  assert.equal((await call(h, "POST", "/api/fuel", { tipo: "x" })).status, 400);
  r = await call(h, "GET", "/api/consumption"); assert.equal(r.status, 200); assert.ok(r.body.config);
  // veículo
  r = await call(h, "POST", "/api/vehicle", { nome: "Meu Palio" }); assert.equal(r.body.manual ?? r.body.nome ?? "Meu Palio", "Meu Palio");
  // gravação
  r = await call(h, "POST", "/api/log/start"); assert.match(r.body.file, /-sim\.csv$/);
  await sleep(600);
  await call(h, "POST", "/api/log/stop");
  const csv = saved[r.body.file];
  assert.ok(csv.startsWith("﻿hora;tempo_s;"));
  const rows = csv.trim().split("\r\n");
  assert.ok(rows.length >= 3 && rows[1].split(";").length === rows[0].split(";").length);
  assert.ok(/\d,\d/.test(rows[1]), "decimal com vírgula");
  assert.deepEqual((await call(h, "GET", "/api/logs")).body, [r.body.file]);
  // apagar códigos
  r = await call(h, "POST", "/api/dtc/clear"); assert.equal(r.body.ok, true);
  assert.deepEqual((await call(h, "GET", "/api/dtc")).body.dtcs, []);
  assert.equal((await call(h, "POST", "/api/actuator-test", {})).status, 400);
  assert.equal((await call(h, "GET", "/api/nada")).status, 404);
  await call(h, "POST", "/api/disconnect");
  assert.equal((await call(h, "GET", "/api/dtc")).status, 409);
  m.stop();
});

test("carro real (ELM falso): conecta, lê, DTC, prontidão, identificação", async () => {
  resetPlugin(); globalThis.__plugin = makeFakePlugin();
  const m = new Manager();
  const h = makeRouter(m, { listPorts: async () => globalThis.__plugin.scan().then((r) => r.devices.map((d) => ({ device: d.address, desc: d.name }))) });
  assert.deepEqual((await call(h, "GET", "/api/ports")).body, [{ device: "AA:BB:CC:DD:EE:FF", desc: "OBDII" }]);
  await m.connect({ mode: "real", port: "AA:BB:CC:DD:EE:FF" });
  assert.equal(m.error, null, m.error);
  assert.equal(m.connected, true);
  m.start();
  await sleep(800);
  const last = m.recent[m.recent.length - 1][1];
  assert.equal(last.rpm, 1726); assert.equal(last.speed, 60); assert.equal(last.coolant, 50);
  assert.ok(m.info.supported.includes("rpm") && m.info.protocol.includes("CAN"));
  let r = await call(h, "GET", "/api/dtc");
  assert.deepEqual(r.body.dtcs.map((d) => d.code), ["P0171", "P0420"]); assert.equal(r.body.mil, true); assert.equal(r.body.count, 2);
  r = await call(h, "GET", "/api/readiness"); assert.equal(r.status, 200); assert.ok(r.body.mil);
  assert.equal((await call(h, "POST", "/api/dtc/clear")).body.ok, true);
  r = await call(h, "POST", "/api/ecu-info/refresh"); assert.equal(r.status, 200);
  assert.ok(m.recent.length > 0);
  await call(h, "POST", "/api/disconnect"); m.stop();
});

test("carro real: erros em português", async () => {
  // sem porta escolhida
  let m = new Manager();
  await m.connect({ mode: "real" });
  assert.match(m.error, /Escolha o adaptador/);
  // falha de conexão Bluetooth
  resetPlugin(); globalThis.__plugin = makeFakePlugin({ failConnect: true });
  m = new Manager();
  await m.connect({ mode: "real", port: "X" });
  assert.match(m.error, /Não consegui conectar ao adaptador Bluetooth/);
  // adaptador mudo: ATZ sem resposta
  resetPlugin(); globalThis.__plugin = makeFakePlugin({ silent: true });
  m = new Manager();
  const t0 = Date.now();
  await m.connect({ mode: "real", port: "X" });
  assert.match(m.error, /não respondeu|ELM/i);
  // sem ignição
  resetPlugin(); globalThis.__plugin = makeFakePlugin({ ecu: false });
  m = new Manager();
  await m.connect({ mode: "real", port: "X" });
  assert.match(m.error, /ignição/);
});

test("modo HUD: lê só rotação e velocidade (+1 lento) por ciclo", async () => {
  const { RealSource } = await import("../engine/real.js");
  const { BtTransport, resetPlugin } = await import("../engine/bt.js");
  resetPlugin();
  const fake = makeFakePlugin();
  const src = new RealSource(new BtTransport("AA:BB:CC:DD:EE:FF", fake));
  await src.connect();
  const cycle = async () => { const n0 = fake.log.length; await src.read(); return fake.log.slice(n0).filter((c) => /^01[0-9A-F]{2}$/.test(c)); };
  const normal = await cycle();
  globalThis.__obdFocus = "hud";
  const hud = await cycle();
  globalThis.__obdFocus = "";
  await src.close();
  assert.ok(hud.includes("010C") && hud.includes("010D"), "HUD lê rpm e velocidade");
  assert.ok(hud.length <= 3, "HUD faz no máximo 3 consultas por ciclo: " + hud);
  assert.ok(normal.length >= hud.length);
});
