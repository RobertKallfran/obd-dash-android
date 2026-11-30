"use strict";
/* Extras do OBD Dash: alertas, cronômetro de desempenho, mín/máx da sessão, modo HUD, prontidão e relatório.
   Tudo roda no navegador a partir dos mesmos quadros de dados do painel (só leitura, nada é enviado ao carro). */
(() => {
  const jget = (k, d) => { try { return JSON.parse(store.get(k, "")) ?? d; } catch { return d; } };
  const jset = (k, v) => store.set(k, JSON.stringify(v));
  const sigName = (k) => state?.signals?.[k]?.label || k;
  const sigUnit = (k) => state?.signals?.[k]?.unit || "";
  const f1 = (v, d = 1) => (v == null ? "—" : Number(v).toFixed(d).replace(".", ","));

  /* ---------------------------------------------------------------- Alertas */
  const DEFAULT_RULES = [
    { id: "coolant", key: "coolant", op: ">", limit: 105, on: true, msg: "Motor muito quente" },
    { id: "rpm", key: "rpm", op: ">", limit: 6000, on: true, msg: "Rotação muito alta" },
    { id: "voltage", key: "voltage", op: "<", limit: 11.8, on: true, msg: "Tensão baixa (bateria/alternador)", needRpm: 500 },
    { id: "stft", key: "stft", op: "abs>", limit: 25, on: true, msg: "Correção de injeção no limite (STFT)" },
    { id: "speed", key: "speed", op: ">", limit: 120, on: false, msg: "Velocidade acima do limite escolhido" },
  ];
  let rules = DEFAULT_RULES.map((r) => ({ ...r, ...(jget("alert." + r.id, {})) }));
  let beepOn = store.get("alert.beep", "1") === "1", vibOn = store.get("alert.vib", "1") === "1";
  const active = new Map();      // id -> {since, hits, miss, last}
  let audio = null;

  function beep() {
    try {
      audio ||= new (window.AudioContext || window.webkitAudioContext)();
      const o = audio.createOscillator(), g = audio.createGain();
      o.type = "sine"; o.frequency.value = 880; g.gain.value = 0.15;
      o.connect(g); g.connect(audio.destination); o.start(); o.stop(audio.currentTime + 0.25);
    } catch { /* sem áudio */ }
  }

  function violated(r, data) {
    const v = data[r.key];
    if (v == null) return false;
    if (r.needRpm && !(data.rpm > r.needRpm)) return false;
    return r.op === ">" ? v > r.limit : r.op === "<" ? v < r.limit : Math.abs(v) > r.limit;
  }

  function evalAlerts(data) {
    const now = Date.now();
    for (const r of rules) {
      if (!r.on) { active.delete(r.id); continue; }
      const st = active.get(r.id) || { hits: 0, miss: 0, shown: false, last: 0 };
      if (violated(r, data)) { st.hits++; st.miss = 0; } else { st.miss++; if (st.miss >= 3) { st.hits = 0; st.shown = false; } }
      if (st.hits >= 2 && !st.shown) {                     // 2 leituras seguidas: evita alarme por ruído
        st.shown = true;
        if (now - st.last > 10000) {
          st.last = now;
          if (beepOn) beep();
          if (vibOn && navigator.vibrate) navigator.vibrate([200, 100, 200]);
        }
      }
      st.value = data[r.key];
      active.set(r.id, st);
    }
    renderAlertBar();
  }

  function renderAlertBar() {
    const bar = $("#alertBar");
    const on = rules.filter((r) => active.get(r.id)?.shown);
    bar.classList.toggle("hidden", !on.length);
    bar.innerHTML = on.map((r) => {
      const st = active.get(r.id);
      return `<span class="alert-chip"><b>⚠ ${esc(r.msg)}</b> ${f1(st.value, r.key === "voltage" ? 1 : 0)} ${esc(sigUnit(r.key))}</span>`;
    }).join("");
  }

  function renderAlertRules() {
    const host = $("#alertRules");
    host.innerHTML = rules.map((r) => `
      <div class="rule">
        <label class="sw"><input type="checkbox" data-id="${r.id}" data-f="on" ${r.on ? "checked" : ""}><span></span></label>
        <div class="rule-txt"><b>${esc(r.msg)}</b><small>${esc(sigName(r.key))} ${r.op === "abs>" ? "fora de ±" : r.op === ">" ? "acima de" : "abaixo de"}</small></div>
        <input class="num" type="number" step="any" data-id="${r.id}" data-f="limit" value="${r.limit}" aria-label="Limite"><small>${esc(sigUnit(r.key))}</small>
      </div>`).join("");
    host.querySelectorAll("input").forEach((el) => el.addEventListener("change", () => {
      const r = rules.find((x) => x.id === el.dataset.id);
      if (el.dataset.f === "on") r.on = el.checked; else { const n = parseFloat(el.value); if (Number.isFinite(n)) r.limit = n; }
      jset("alert." + r.id, { on: r.on, limit: r.limit });
    }));
  }

  /* ---------------------------------------------------------------- Desempenho */
  const perf = { phase: "idle", target: parseInt(store.get("perf.target", "60"), 10), t0: 0, runs: jget("perf.runs", []) };

  function perfFrame(t, v) {
    if (v == null) return;
    const el = $("#perfTime"), msg = $("#perfMsg");
    if (perf.phase === "idle") { perf.phase = v < 2 ? "armed" : "wait"; }
    if (perf.phase === "wait" && v < 2) perf.phase = "armed";
    if (perf.phase === "armed" && v >= 2) { perf.phase = "run"; perf.t0 = perf.tPrev ?? t; perf.vmax = v; }
    if (perf.phase === "run") {
      perf.vmax = Math.max(perf.vmax, v);
      const el_t = t - perf.t0;
      if (v >= perf.target) {
        const prev = perf.runs.filter((r) => r.alvo === perf.target).reduce((m, r) => Math.min(m, r.s), Infinity);
        const run = { alvo: perf.target, s: Math.round(el_t * 10) / 10, quando: new Date().toISOString() };
        perf.runs.unshift(run); perf.runs = perf.runs.slice(0, 30); jset("perf.runs", perf.runs);
        perf.phase = "done"; perf.result = run; perf.record = run.s < prev;
      } else if (v < perf.vmax - 8 && perf.vmax > 15) { perf.phase = "fail"; }   // soltou o acelerador
      else if (el_t > 60) perf.phase = "fail";
      else el.textContent = f1(el_t) + " s";
    }
    perf.tPrev = t;
    if (perf.phase === "done" && v < 2) perf.phase = "armed";
    if (perf.phase === "fail" && v < 2) perf.phase = "armed";
    const text = {
      idle: "Aguardando dados…", wait: "Pare o carro para armar.", armed: `Pronto: acelere de 0 até ${perf.target} km/h.`,
      run: "Cronometrando…", done: perf.record ? "🏆 Novo recorde!" : "Concluído. Pare para repetir.", fail: "Interrompido. Pare para tentar de novo.",
    }[perf.phase];
    msg.textContent = text;
    if (perf.phase === "armed") el.textContent = "0,0 s";
    if (perf.phase === "done") el.textContent = f1(perf.result.s) + " s";
    $("#perfBox").dataset.phase = perf.phase;
    if (!perf.shown || perf.shownRuns !== perf.runs.length) renderPerfRuns();
  }

  function renderPerfRuns() {
    perf.shown = true; perf.shownRuns = perf.runs.length;
    const best = {};
    perf.runs.forEach((r) => { best[r.alvo] = Math.min(best[r.alvo] ?? Infinity, r.s); });
    $("#perfBest").innerHTML = Object.keys(best).sort((a, b) => a - b).map((a) => `<span class="chip">0–${a}: <b>${f1(best[a])} s</b></span>`).join("") || '<span class="muted small">Sem corridas ainda.</span>';
    $("#perfRuns").innerHTML = perf.runs.slice(0, 6).map((r) => `<li>0–${r.alvo} km/h <b>${f1(r.s)} s</b> <small>${fdate(r.quando)}</small></li>`).join("");
  }

  /* ---------------------------------------------------------------- Mín / Máx / Média */
  let stats = {}, statsSince = Date.now(), statsDirty = false, statsDrawn = 0;
  function statFrame(data) {
    for (const [k, v] of Object.entries(data)) {
      if (v == null || typeof v !== "number") continue;
      const s = (stats[k] ||= { min: v, max: v, sum: 0, n: 0 });
      s.min = Math.min(s.min, v); s.max = Math.max(s.max, v); s.sum += v; s.n++;
    }
    statsDirty = true;
  }
  function renderStats() {
    if (!statsDirty || Date.now() - statsDrawn < 1000 || !state) return;
    statsDrawn = Date.now(); statsDirty = false;
    const keys = Object.keys(state.signals).filter((k) => stats[k]);
    $("#statsBody").innerHTML = keys.map((k) => {
      const s = stats[k], d = state.signals[k].dec ?? 0;
      return `<tr><td>${esc(sigName(k))}</td><td>${f1(s.min, d)}</td><td>${f1(s.sum / s.n, d)}</td><td>${f1(s.max, d)}</td><td class="u">${esc(sigUnit(k))}</td></tr>`;
    }).join("") || '<tr><td colspan="5" class="muted">Conecte para começar a registrar.</td></tr>';
    const min = Math.round((Date.now() - statsSince) / 60000);
    $("#statsSince").textContent = `desde ${new Date(statsSince).toLocaleTimeString("pt-BR", { timeStyle: "short" })} (${min} min)`;
  }

  /* ---------------------------------------------------------------- HUD */
  let hudOn = false, wake = null;
  const hud = $("#hud");
  async function hudOpen() {
    hudOn = true; hud.classList.remove("hidden"); hud.classList.toggle("mirror", store.get("hud.mirror", "0") === "1");
    try { wake = await navigator.wakeLock?.request("screen"); } catch { wake = null; }
    try { await hud.requestFullscreen?.(); } catch { /* ok */ }
  }
  function hudClose() {
    hudOn = false; hud.classList.add("hidden");
    try { wake?.release(); } catch { /* ok */ }
    wake = null;
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
  }
  function hudFrame(data) {
    if (!hudOn) return;
    $("#hudSpeed").textContent = fmt(data.speed, 0);
    $("#hudRpm").textContent = fmt(data.rpm, 0);
    $("#hudBar").style.width = Math.min(100, (data.rpm || 0) / 70) + "%";
    $("#hudBar").dataset.hot = (data.rpm || 0) > 5500 ? "1" : "";
    $("#hudCool").textContent = fmt(data.coolant, 0);
    $("#hudVolt").textContent = f1(data.voltage, 1);
    $("#hudWarn").classList.toggle("hidden", !rules.some((r) => active.get(r.id)?.shown));
    $("#hudWarn").textContent = "⚠ " + (rules.find((r) => active.get(r.id)?.shown)?.msg || "");
  }

  /* ---------------------------------------------------------------- Prontidão */
  async function loadReadiness() {
    const host = $("#readyBody"), btn = $("#btnReady");
    btn.disabled = true; host.innerHTML = '<p class="muted small">Consultando a central…</p>';
    try {
      const r = await api("/api/readiness");
      lastReady = r;
      host.innerHTML = `<p class="ready-sum ${r.pronto ? "ok" : "pend"}">${r.pronto ? "✔ Todos os monitores completos" : `⏳ ${r.incompletos.length} monitor(es) incompleto(s)`}</p>
        <ul class="ready-list">${r.monitores.map((m) => `<li class="${m.completo ? "ok" : "pend"}"><i></i>${esc(m.nome)}<small>${m.completo ? "completo" : "incompleto"}${m.continuo ? " · contínuo" : ""}</small></li>`).join("")}</ul>
        <p class="muted small">Luz de falha (MIL): ${r.mil ? "acesa" : "apagada"} · ${r.dtc_count} código(s) · motor ${esc(r.tipo)}. Monitores "incompletos" são normais logo depois de apagar códigos ou desligar a bateria: o carro precisa rodar alguns ciclos de condução.</p>`;
    } catch (e) {
      host.innerHTML = `<p class="muted small">${esc(e.message)}</p>`;
    } finally { btn.disabled = false; }
  }
  let lastReady = null;

  /* ---------------------------------------------------------------- Relatório */
  async function report() {
    const [veh, ecu, dtc] = await Promise.all([api("/api/vehicle").catch(() => ({})), api("/api/ecu-info").catch(() => ({})), api("/api/dtc/last").catch(() => ({}))]);
    let ready = lastReady;
    if (state?.connected && !ready) { try { ready = await api("/api/readiness"); } catch { /* ok */ } }
    const v = veh.veiculo || veh;
    const rows = Object.keys(state.signals).filter((k) => stats[k]).map((k) => {
      const s = stats[k], d = state.signals[k].dec ?? 0;
      return `<tr><td>${esc(sigName(k))}</td><td>${f1(s.min, d)}</td><td>${f1(s.sum / s.n, d)}</td><td>${f1(s.max, d)}</td><td>${esc(sigUnit(k))}</td></tr>`;
    }).join("");
    const dt = (dtc.dtcs || []).map((x) => `<li><b>${esc(x.code)}</b> ${esc(x.desc || "")}</li>`).join("") || "<li>Nenhum código lido.</li>";
    const best = {}; perf.runs.forEach((r) => { best[r.alvo] = Math.min(best[r.alvo] ?? Infinity, r.s); });
    const html = `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><title>Relatório OBD Dash</title>
<style>body{font:14px/1.5 system-ui,Segoe UI,Arial;margin:32px auto;max-width:820px;color:#16202e;padding:0 16px}h1{margin:0}h2{border-bottom:2px solid #4d8dff;padding-bottom:4px;margin-top:28px;font-size:16px}
table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #d9e1ec;padding:4px 8px;text-align:right}td:first-child,th:first-child{text-align:left}th{background:#eef3fb}
.m{color:#5b6b80}button{padding:8px 14px;margin-bottom:12px}@media print{button{display:none}}</style>
<button onclick="print()">Imprimir / salvar em PDF</button>
<h1>Relatório de diagnóstico</h1><div class="m">OBD Dash ${esc($("#appVer").textContent)} · gerado em ${new Date().toLocaleString("pt-BR")} · ${state.mode === "sim" ? "DADOS DE SIMULAÇÃO" : "carro real"}</div>
<h2>Veículo</h2><p>${esc(v.nome || [v.marca, v.modelo].filter(Boolean).join(" ") || "não identificado")}${v.vin ? " · VIN " + esc(v.vin) : ""}<br>
Central: ${esc(ecu.modelo || ecu.id_ascii || "—")} · Protocolo: ${esc(ecu.protocolo || state.info?.protocol || "—")}</p>
<h2>Códigos de falha</h2><ul>${dt}</ul>
<h2>Monitores de prontidão</h2>${ready ? `<p>${ready.pronto ? "Todos completos." : "Incompletos: " + esc(ready.incompletos.join(", "))}</p>` : "<p>Não consultado.</p>"}
<h2>Desempenho</h2><p>${Object.keys(best).sort((a, b) => a - b).map((a) => `0–${a} km/h: <b>${f1(best[a])} s</b>`).join(" · ") || "Sem corridas registradas."}</p>
<h2>Resumo da sessão (mín / média / máx)</h2><table><tr><th>Sensor</th><th>Mín</th><th>Média</th><th>Máx</th><th></th></tr>${rows || '<tr><td colspan="5">Sem dados.</td></tr>'}</table>
<p class="m" style="margin-top:28px">Projeto pessoal de ${esc($("#author").textContent)}. Valores lidos da central; estimativas não substituem diagnóstico profissional.</p></html>`;
    const w = window.open("", "_blank");
    if (w) { w.document.write(html); w.document.close(); return; }
    const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(new Blob([html], { type: "text/html" })), download: "relatorio-obd-dash.html" });
    document.body.append(a); a.click(); a.remove();
  }

  /* ---------------------------------------------------------------- ligação com o painel */
  window.extrasFrame = (frame) => {
    const d = frame.data;
    if (!state?.connected) return;
    evalAlerts(d); perfFrame(frame.t, d.speed); statFrame(d); renderStats(); hudFrame(d);
  };
  window.extrasState = (s) => {
    if (s.connected !== extrasState.was) {
      if (s.connected) { stats = {}; statsSince = Date.now(); perf.phase = "idle"; lastReady = null; $("#readyBody").innerHTML = ""; }
      extrasState.was = s.connected;
    }
    $("#btnReady").disabled = !s.connected;
    renderAlertRules();
  };

  $("#perfTarget").value = String(perf.target);
  $("#perfTarget").addEventListener("change", (e) => { perf.target = parseInt(e.target.value, 10); store.set("perf.target", perf.target); perf.phase = "idle"; });
  $("#perfClear").addEventListener("click", () => { perf.runs = []; jset("perf.runs", []); renderPerfRuns(); });
  $("#statsReset").addEventListener("click", () => { stats = {}; statsSince = Date.now(); statsDirty = true; statsDrawn = 0; renderStats(); });
  $("#alertBeep").checked = beepOn; $("#alertVib").checked = vibOn;
  $("#alertBeep").addEventListener("change", (e) => { beepOn = e.target.checked; store.set("alert.beep", beepOn ? "1" : "0"); if (beepOn) beep(); });
  $("#alertVib").addEventListener("change", (e) => { vibOn = e.target.checked; store.set("alert.vib", vibOn ? "1" : "0"); if (vibOn) navigator.vibrate?.(150); });
  $("#btnHud").addEventListener("click", hudOpen);
  $("#hudClose").addEventListener("click", hudClose);
  $("#hudMirror").addEventListener("click", () => { const m = !hud.classList.contains("mirror"); hud.classList.toggle("mirror", m); store.set("hud.mirror", m ? "1" : "0"); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && hudOn) hudClose(); });
  document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement && hudOn) hudClose(); });
  $("#btnReady").addEventListener("click", loadReadiness);
  $("#btnReport").addEventListener("click", () => report().catch((e) => alert("Não consegui gerar o relatório: " + e.message)));
  $("#alertBar").addEventListener("click", () => { for (const st of active.values()) st.shown = false; renderAlertBar(); });
  renderAlertRules(); renderPerfRuns();
})();
