import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { estimate } from "../engine/consumption.js";
import { DEFAULT_CFG } from "../engine/data.js";
import { decode } from "../engine/obd.js";

const P = JSON.parse(readFileSync(new URL("./parity.json", import.meta.url)));

test("consumo: JS == Python (mesmas entradas, 60 casos)", () => {
  for (const { d, t, r } of P.cons) {
    const j = estimate(d, t, DEFAULT_CFG);
    assert.equal(j.origem, r.origem, JSON.stringify(d));
    if (r.lh == null) assert.equal(j.lh, null);
    else assert.ok(Math.abs(j.lh - r.lh) < 1e-9, `${JSON.stringify(d)} ${j.lh} vs ${r.lh}`);
  }
});

test("PIDs: JS == Python (50 sinais x 4 entradas)", () => {
  for (const { k, data, v } of P.dec) {
    const j = decode(k, data);
    if (v == null) assert.equal(j, null, `${k} ${data}`);
    else assert.ok(Math.abs(j - v) < 1e-9, `${k} ${data}: ${j} vs ${v}`);
  }
});
