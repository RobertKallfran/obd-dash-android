"use strict";

const $ = (s, r = document) => r.querySelector(s);
const WINDOW_S = 60;

let ws = null;
let state = null;            // último quadro "state" do servidor
const store = {   // preferências leves guardadas no navegador (o resto fica no servidor)
  get(k, d) { try { const v = localStorage.getItem("obddash." + k); return v == null ? d : v; } catch { return d; } },
  set(k, v) { try { localStorage.setItem("obddash." + k, v); } catch { /* ignora */ } },
};
let selected = store.get("selected", "rpm");   // sinal mostrado no gráfico grande
const latest = {};           // último valor de cada sinal
const hist = {};             // sinal -> [[t, valor], ...] (últimos 60 s)
const gauges = {};

const css = getComputedStyle(document.documentElement);
const COLOR = {
  accent: css.getPropertyValue("--accent").trim(),
  line: css.getPropertyValue("--line").trim(),
  muted: css.getPropertyValue("--muted").trim(),
};

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const fdate = (iso) => (iso ? new Date(iso).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }) : "");
const fmt = (v, dec = 0) => (v == null || Number.isNaN(v) ? "—" : Number(v).toFixed(dec));

async function api(path, opts = {}) {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...opts,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.detail || res.statusText);
  return body;
}

/* ===================== Gauges (SVG) ===================== */
function polar(cx, cy, r, deg) {
  const a = ((deg - 90) * Math.PI) / 180;
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
}
function arc(cx, cy, r, a0, a1) {
  const [x0, y0] = polar(cx, cy, r, a0);
  const [x1, y1] = polar(cx, cy, r, a1);
  return `M${x0.toFixed(2)} ${y0.toFixed(2)} A${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

function makeGauge(host, cfg) {
  const cx = 100, cy = 100, r = 70, A0 = -135, A1 = 135;
  const ang = (v) => A0 + (A1 - A0) * Math.min(1, Math.max(0, (v - cfg.min) / (cfg.max - cfg.min)));
  let ticks = "";
  for (let v = cfg.min; v <= cfg.max + 1e-9; v += cfg.major) {
    const a = ang(v);
    const [x0, y0] = polar(cx, cy, r + 9, a);
    const [x1, y1] = polar(cx, cy, r + 14, a);
    const [tx, ty] = polar(cx, cy, r + 24, a);
    ticks += `<line class="g-tick" x1="${x0}" y1="${y0}" x2="${x1}" y2="${y1}"/>` +
             `<text class="g-tl" x="${tx}" y="${ty}">${cfg.tick ? cfg.tick(v) : v}</text>`;
  }
  host.innerHTML = `
    <svg viewBox="0 0 200 190" role="img" aria-label="${cfg.label}">
      <path class="g-track" d="${arc(cx, cy, r, A0, A1)}"/>
      ${cfg.red != null ? `<path class="g-red" d="${arc(cx, cy, r, ang(cfg.red), A1)}"/>` : ""}
      <path class="g-val" d=""/>
      ${ticks}
      <text class="g-num" x="100" y="108">—</text>
      <text class="g-unit" x="100" y="128">${cfg.unit}</text>
      <text class="g-label" x="100" y="178">${cfg.label}</text>
    </svg>`;
  const g = { cfg, cur: cfg.min, target: null, path: $(".g-val", host), num: $(".g-num", host) };
  g.ang = ang;
  gauges[cfg.key] = g;
}

function animate() {
  for (const g of Object.values(gauges)) {
    const tgt = g.target == null ? g.cfg.min : g.target;
    g.cur += (tgt - g.cur) * 0.25;
    if (Math.abs(tgt - g.cur) < 0.05) g.cur = tgt;
    const a = g.ang(g.cur);
    g.path.setAttribute("d", a > -134.5 ? arc(100, 100, 70, -135, a) : "");
    g.num.textContent = g.target == null ? "—" : Math.round(g.target);
  }
  requestAnimationFrame(animate);
}

/* ===================== Cartões ===================== */
const CORE = ["coolant", "throttle", "load", "map", "maf", "intake", "timing", "stft", "ltft", "o2", "voltage",
  "fuel_level", "fuel_pressure", "eqratio"];   // o que aparece antes de conectar
let grpSel = store.get("grp", "all");

function buildCards(signals) {
  const wrap = $("#cardsGrid");
  wrap.innerHTML = "";
  for (const [key, s] of Object.entries(signals)) {
    if (key === "rpm" || key === "speed") continue;
    const b = document.createElement("button");
    b.className = "metric na";
    b.type = "button";
    b.dataset.key = key;
    b.dataset.grp = s.grupo ?? 0;
    b.innerHTML = `<div class="lbl">${s.label}</div>
      <div class="val"><span class="v">—</span><small>${s.unit}</small></div>
      <canvas></canvas><div class="na-note"></div>`;
    b.addEventListener("click", () => { selectSignal(key); showChartIfMobile(); });
    wrap.appendChild(b);
  }
}

/* Mostra só os sensores que o carro informa (ou os básicos, sem conexão), filtrados pela guia escolhida. */
function applyCardFilter() {
  if (!state) return;
  const sup = state.connected && state.supported?.length ? new Set(state.supported) : new Set(CORE);
  const groups = state.groups || [];
  const counts = {};
  let total = 0;
  document.querySelectorAll("#cardsGrid .metric").forEach((el) => {
    const ok = sup.has(el.dataset.key);
    el.dataset.ok = ok ? "1" : "";
    if (ok) { counts[el.dataset.grp] = (counts[el.dataset.grp] || 0) + 1; total++; }
  });
  const present = Object.keys(counts);
  if (grpSel !== "all" && !counts[grpSel]) grpSel = "all";
  const tabs = $("#grpTabs");
  const sig = JSON.stringify([total, counts, grpSel]);
  if (tabs.dataset.sig !== sig) {
    tabs.dataset.sig = sig;
    tabs.classList.toggle("hidden", present.length < 2);
    tabs.innerHTML = [["all", "Todos", total], ...present.map((g) => [g, groups[g] || `Grupo ${g}`, counts[g]])]
      .map(([g, n, c]) => `<button type="button" role="tab" class="grp-tab${String(g) === String(grpSel) ? " on" : ""}" data-g="${g}">${esc(n)} <i>${c}</i></button>`).join("");
    tabs.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
      grpSel = b.dataset.g; store.set("grp", grpSel); applyCardFilter();
    }));
  }
  document.querySelectorAll("#cardsGrid .metric").forEach((el) =>
    el.classList.toggle("hidden", !el.dataset.ok || (grpSel !== "all" && el.dataset.grp !== String(grpSel))));
  layoutGrid();
}

/* Grade sem buracos: calcula as colunas pela largura e estica os cartões da última linha para fechá-la. */
function layoutGrid() {
  const grid = $("#cardsGrid");
  if (!grid || !grid.clientWidth) return;
  const gap = 12, minW = mobile ? 140 : 190;
  const cols = mobile ? 2 : Math.max(1, Math.floor((grid.clientWidth + gap) / (minW + gap)));
  grid.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
  const vis = [...grid.querySelectorAll(".metric:not(.hidden)")];
  vis.forEach((el) => { el.style.gridColumn = ""; });
  const r = vis.length % cols;
  if (r) {   // última linha (ou a única, se houver poucos cartões) reparte as colunas entre os seus cartões
    const base = Math.floor(cols / r), extra = cols % r;
    vis.slice(-r).forEach((el, i) => { el.style.gridColumn = `span ${base + (i < extra ? 1 : 0)}`; });
  }
}
new ResizeObserver(() => layoutGrid()).observe(document.querySelector("#cardsGrid"));

function selectSignal(key) {
  selected = key;
  store.set("selected", key);
  document.querySelectorAll(".metric, .gauge").forEach((el) =>
    el.classList.toggle("sel", el.dataset.key === key));
  $("#chartTitle").textContent = state?.signals?.[key]?.label ?? key;
  renderSigInfo();
  drawChart();
}

function showChartIfMobile() {
  if (!mobile) return;
  activeTab = "chart";
  store.set("tab", activeTab);
  window.scrollTo(0, 0);
  applyLayout();
}

function updateCards(data) {
  document.querySelectorAll("#cardsGrid .metric").forEach((el) => {
    if (el.classList.contains("hidden")) return;
    const k = el.dataset.key;
    const v = data[k];
    const dec = state.signals[k].dec;
    $(".v", el).textContent = fmt(v, dec);
    el.classList.toggle("na", v == null);
    $(".na-note", el).textContent = v == null ? "sem dados / não suportado" : "";
    spark($("canvas", el), hist[k] || [], state.signals[k]);
  });
}

/* ===================== Canvas ===================== */
function fit(c) {
  const dpr = window.devicePixelRatio || 1;
  const w = c.clientWidth, h = c.clientHeight;
  if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
  }
  const g = c.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  return [g, w, h];
}

function spark(canvas, pts, sig) {
  const [g, w, h] = fit(canvas);
  if (pts.length < 2) return;
  const now = pts[pts.length - 1][0];
  let lo = Infinity, hi = -Infinity;
  for (const [, v] of pts) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  const span = Math.max(hi - lo, (sig.max - sig.min) * 0.05);
  const mid = (hi + lo) / 2;
  lo = mid - span / 2; hi = mid + span / 2;
  g.beginPath();
  pts.forEach(([t, v], i) => {
    const x = w - ((now - t) / WINDOW_S) * w;
    const y = h - 2 - ((v - lo) / (hi - lo)) * (h - 4);
    i ? g.lineTo(x, y) : g.moveTo(x, y);
  });
  g.strokeStyle = COLOR.accent;
  g.lineWidth = 1.4;
  g.stroke();
}

function drawChart() {
  const c = $("#chart");
  const [g, w, h] = fit(c);
  const sig = state?.signals?.[selected];
  const pts = hist[selected] || [];
  const pl = 48, pr = 12, pt = 10, pb = 24;
  const pw = w - pl - pr, ph = h - pt - pb;

  let lo = sig ? sig.min : 0, hi = sig ? sig.max : 1;
  if (pts.length > 1) {
    lo = Infinity; hi = -Infinity;
    for (const [, v] of pts) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    const span = Math.max(hi - lo, (sig.max - sig.min) * 0.1);
    const mid = (hi + lo) / 2;
    lo = mid - span * 0.6; hi = mid + span * 0.6;
  }
  const dec = sig ? sig.dec : 0;

  g.font = "11px ui-monospace, Consolas, monospace";
  g.fillStyle = COLOR.muted;
  g.strokeStyle = COLOR.line;
  g.lineWidth = 1;
  g.textBaseline = "middle";
  g.textAlign = "right";
  for (let i = 0; i <= 4; i++) {
    const y = pt + (ph * i) / 4;
    g.beginPath(); g.moveTo(pl, y); g.lineTo(w - pr, y); g.stroke();
    g.fillText((hi - ((hi - lo) * i) / 4).toFixed(dec), pl - 6, y);
  }
  g.textAlign = "center";
  g.textBaseline = "top";
  [["-60 s", 0, "left"], ["-30 s", 0.5, "center"], ["agora", 1, "right"]].forEach(([t, f, al]) => {
    g.textAlign = al;   // as pontas ficam alinhadas para dentro, para o texto não ser cortado
    g.fillText(t, pl + pw * f, h - pb + 7);
  });

  if (pts.length < 2) return;
  const now = pts[pts.length - 1][0];
  const X = (t) => pl + pw - ((now - t) / WINDOW_S) * pw;
  const Y = (v) => pt + ph - ((v - lo) / (hi - lo)) * ph;

  const grad = g.createLinearGradient(0, pt, 0, pt + ph);
  grad.addColorStop(0, "rgba(77,141,255,.30)");
  grad.addColorStop(1, "rgba(77,141,255,0)");
  g.beginPath();
  pts.forEach(([t, v], i) => (i ? g.lineTo(X(t), Y(v)) : g.moveTo(X(t), Y(v))));
  g.lineTo(X(now), pt + ph);
  g.lineTo(X(pts[0][0]), pt + ph);
  g.closePath();
  g.fillStyle = grad;
  g.fill();

  g.beginPath();
  pts.forEach(([t, v], i) => (i ? g.lineTo(X(t), Y(v)) : g.moveTo(X(t), Y(v))));
  g.strokeStyle = COLOR.accent;
  g.lineWidth = 2;
  g.stroke();

  const last = pts[pts.length - 1];
  g.beginPath();
  g.arc(X(last[0]), Y(last[1]), 3.5, 0, Math.PI * 2);
  g.fillStyle = COLOR.accent;
  g.fill();
}

/* ===================== Dados em tempo real ===================== */
function ingest(frame) {
  const t = frame.t;
  for (const [k, v] of Object.entries(frame.data)) {
    latest[k] = v;
    if (v == null) continue;
    const arr = (hist[k] ||= []);
    arr.push([t, v]);
    while (arr.length && t - arr[0][0] > WINDOW_S + 2) arr.shift();
  }
}

function show(frame) {
  for (const k of ["rpm", "speed"]) if (gauges[k]) gauges[k].target = frame.data[k];
  updateCards(frame.data);
  drawChart();
}

function onData(frame) {
  if (!state) return;
  ingest(frame);
  show(frame);
  if (frame.cons) renderCons(frame.cons);
  actState();
  window.extrasFrame?.(frame);
}

// Ao abrir/recarregar a página, o servidor devolve os últimos 2 minutos: o gráfico não nasce vazio.
function onHistory(msg) {
  if (!state || !msg.frames.length) return;
  for (const k of Object.keys(hist)) delete hist[k];
  msg.frames.forEach(ingest);
  show(msg.frames[msg.frames.length - 1]);
}

function onState(s) {
  const first = state === null;
  const signalsChanged = !state || JSON.stringify(state.signals) !== JSON.stringify(s.signals);
  state = s;
  window.extrasState?.(s);

  if (signalsChanged) {
    buildCards(s.signals);
    selectSignal(selected);
  }
  applyCardFilter();
  if (first) {
    $(`input[name=mode][value=${s.mode}]`).checked = true;   // o servidor é quem sabe o modo atual
    $("#protocol").value = store.get("protocol", "");
    $("#baud").value = store.get("baud", "");
    syncModeFields();
    loadLastDtc();
  }

  $("#statusPill").classList.toggle("on", s.connected);
  $("#statusPill").classList.toggle("off", !s.connected);
  $("#statusText").textContent = s.connected
    ? `Conectado · ${s.mode === "sim" ? "Simulação" : s.protocol}`
    : "Desconectado";
  const badge = $("#modeBadge");
  badge.textContent = s.mode === "sim" ? "Simulação" : "Carro real";
  badge.classList.toggle("real", s.mode === "real");

  $("#connInfo").textContent = s.connected && s.mode === "real"
    ? `Porta ${s.port} · protocolo ${s.protocol} · ${s.supported.length} sinais suportados`
    : "";
  const err = $("#connError");
  err.textContent = s.error || "";
  err.classList.toggle("hidden", !s.error);
  refreshConnBtn();
  renderEcu();
  consModeText();
  buildActIds();
  actState();
  updateFuelUI();
  renderTrim();

  if (!s.connected) {
    for (const g of Object.values(gauges)) g.target = null;
  }

  $("#btnLog").textContent = s.logging ? "Parar gravação" : "Iniciar gravação";
  $("#btnLog").disabled = !s.connected;
  $("#btnDtc").disabled = !s.connected;
  $("#btnClear").disabled = !s.connected;
  $("#logMsg").textContent = s.logging
    ? `Gravando em logs/${s.log_file}`
    : "Grava todos os sinais, várias vezes por segundo, para analisar depois.";
  loadLogs();
  loadHistory();
}

function connectWS() {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  ws = new WebSocket(`${proto}://${location.host}/ws`);
  ws.onmessage = (ev) => {
    const f = JSON.parse(ev.data);
    if (f.type === "data") onData(f);
    else if (f.type === "history") onHistory(f);
    else if (f.type === "actuator") actEvent(f);
    else onState(f);
  };
  ws.onclose = () => {
    $("#statusText").textContent = "Servidor offline - tentando reconectar...";
    $("#statusPill").classList.replace("on", "off");
    setTimeout(connectWS, 1500);
  };
}

/* ===================== Conexão ===================== */
function currentMode() {
  return document.querySelector("input[name=mode]:checked").value;
}
function syncModeFields() {
  const real = currentMode() === "real";
  $("#realFields").classList.toggle("hidden", !real);
  placeThumb($("input[name=mode]").closest(".seg"));
  refreshConnBtn();
  if (real) loadPorts();
}
async function loadPorts() {
  try {
    const ports = await api("/api/ports");
    const sel = $("#port");
    const keep = sel.value;
    sel.innerHTML = '<option value="">Automática</option>' +
      ports.map((p) => `<option value="${p.device}">${p.device} - ${p.desc}</option>`).join("");
    sel.value = keep || store.get("port", "");
  } catch { /* lista fica só com "Automática" */ }
}

document.querySelectorAll("input[name=mode]").forEach((r) => r.addEventListener("change", syncModeFields));
$("#btnPorts").addEventListener("click", loadPorts);

// Um botão só: "Conectar" (azul) -> "Conectando..." -> "Desconectar" (vermelho vazado).
// Se você escolhe outro modo enquanto está conectado, ele volta a dizer "Conectar".
let connBusy = false;
function refreshConnBtn() {
  const btn = $("#btnConnect");
  const on = !!state && state.connected && state.mode === currentMode();
  const st = connBusy ? "busy" : on ? "on" : "off";
  btn.dataset.state = st;
  btn.setAttribute("aria-label", { off: "Conectar", on: "Desconectar", busy: $("#busyTxt").textContent }[st]);
}

$("#btnConnect").addEventListener("click", async () => {
  if (connBusy) return;
  const disconnecting = $("#btnConnect").dataset.state === "on";
  connBusy = true;
  $("#busyTxt").textContent = disconnecting ? "Desconectando..." : "Conectando...";
  refreshConnBtn();
  try {
    if (disconnecting) {
      onState(await api("/api/disconnect", { method: "POST" }));
    } else {
      for (const k of Object.keys(hist)) delete hist[k];
      store.set("port", $("#port").value);
      store.set("protocol", $("#protocol").value);
      store.set("baud", $("#baud").value);
      onState(await api("/api/connect", {
        method: "POST",
        body: JSON.stringify({
          mode: currentMode(),
          port: $("#port").value || null,
          baud: $("#baud").value ? Number($("#baud").value) : null,
          protocol: $("#protocol").value || null,
        }),
      }));
    }
  } catch (e) {
    $("#connError").textContent = e.message;
    $("#connError").classList.remove("hidden");
  } finally {
    connBusy = false;
    refreshConnBtn();
  }
});

/* ===================== DTC ===================== */
function renderDtcs(res) {
  const list = $("#dtcList");
  list.innerHTML = "";
  const lamp = $("#milLamp");
  if (res.mil == null) lamp.classList.add("hidden");
  else {
    lamp.classList.remove("hidden");
    lamp.textContent = res.mil ? "MIL acesa" : "MIL apagada";
    lamp.classList.toggle("off", !res.mil);
  }
  for (const d of res.dtcs) {
    const li = document.createElement("li");
    li.innerHTML = `<span class="code">${d.code}</span>
      <div class="d"><strong>${d.desc_pt}</strong>
        <p>${d.explicacao}</p>
        <p class="causas"><b>Causas comuns:</b> ${d.causas}</p></div>`;
    list.appendChild(li);
  }
  $("#dtcMsg").textContent = res.dtcs.length
    ? `${res.dtcs.length} código(s) armazenado(s). Descrições genéricas SAE; códigos P1xxx variam por fabricante.`
    : "Nenhum código de falha armazenado.";
}

$("#btnDtc").addEventListener("click", async () => {
  $("#dtcMsg").textContent = "Consultando a ECU...";
  try { renderDtcs(await api("/api/dtc")); loadHistory(); }
  catch (e) { $("#dtcMsg").textContent = `Erro: ${e.message}`; }
});

$("#btnClear").addEventListener("click", async () => {
  const ok = confirm(
    "Apagar os códigos de falha?\n\n" +
    "O padrão OBD-II só permite apagar TODOS os códigos de uma vez (não dá para escolher um).\n" +
    "Os códigos atuais serão salvos no Histórico antes de apagar.\n\n" +
    "Também são apagados os dados de congelamento (freeze frame) e zerados os monitores de " +
    "prontidão da ECU. Se o defeito continua, a luz volta a acender.");
  if (!ok) return;
  try {
    const r = await api("/api/dtc/clear", { method: "POST" });
    renderDtcs(await api("/api/dtc"));
    $("#dtcMsg").textContent = `${r.salvos} código(s) salvo(s) no histórico e apagados da ECU.`;
    loadHistory();
  } catch (e) { $("#dtcMsg").textContent = `Erro: ${e.message}`; }
});

/* ===================== Histórico de DTC ===================== */
async function loadLastDtc() {
  try {
    const r = await api("/api/dtc/last");
    if (r && r.dtcs) {
      renderDtcs(r);
      $("#dtcMsg").textContent += ` Última leitura: ${fdate(r.lido_em)}.`;
    }
  } catch { /* ignora */ }
}

async function loadHistory() {
  if (!state) return;
  let items;
  try { items = await api("/api/dtc/history"); } catch { return; }
  items = items.filter((e) => e.modo === state.mode);   // newest first

  $("#btnClearHist").classList.toggle("hidden", state.mode !== "sim" || !items.length);

  const total = {}, ordinal = new Map();
  [...items].reverse().forEach((e) => {            // do mais antigo ao mais novo
    total[e.code] = (total[e.code] || 0) + 1;
    ordinal.set(e.id, total[e.code]);
  });
  const rec = Object.entries(total).filter(([, n]) => n > 1);

  const sum = $("#histSummary");
  if (!items.length) {
    sum.textContent = 'Nenhum código registrado ainda. Cada leitura em "Ler códigos" alimenta este histórico.';
  } else {
    sum.innerHTML = `${items.length} ocorrência(s) registrada(s).` + (rec.length
      ? ` Códigos que voltaram:<div class="hist-summary-list">${rec.map(([c, n]) =>
          `<span class="tag rec">${esc(c)} · ${n} vezes</span>`).join("")}</div>`
      : "");
  }

  $("#histList").innerHTML = items.map((e) => {
    const ativo = !e.resolvido_em;
    const n = ordinal.get(e.id);
    return `<li><details>
      <summary>
        <span class="code">${esc(e.code)}</span><strong>${esc(e.nome)}</strong>
        <span class="tag ${ativo ? "active" : "done"}">${ativo ? "ainda ativo" : "resolvido"}</span>
        ${n > 1 ? `<span class="tag rec">${n}ª vez</span>` : ""}
        <span class="when">visto em ${fdate(e.visto_em)}</span>
      </summary>
      <div class="body">
        <p>${esc(e.explicacao)}</p>
        <p class="causas"><b>Causas comuns:</b> ${esc(e.causas)}</p>
        <p class="causas">Primeira vez que este código apareceu: <b>${fdate(e.primeira_vez)}</b>` +
        `${n > 1 ? ` · Esta ocorrência começou em: ${fdate(e.visto_em)}` : ""} · Última leitura: ${fdate(e.ultima_leitura)}` +
        `${ativo ? "" : ` · Deixou de aparecer: ${fdate(e.resolvido_em)} (${esc(e.motivo)})`}</p>
      </div></details></li>`;
  }).join("");
}

$("#btnClearHist").addEventListener("click", async () => {
  if (!confirm("Apagar o histórico da simulação? O histórico do carro real não é afetado.")) return;
  await api("/api/dtc/history?mode=sim", { method: "DELETE" });
  loadHistory();
});

/* ===================== Log CSV ===================== */
async function loadLogs() {
  try {
    const files = await api("/api/logs");
    $("#logList").innerHTML = files.slice(0, 8).map((f) =>
      `<li><a href="/api/logs/${f}" download>${f}</a></li>`).join("");
  } catch { /* ignora */ }
}
$("#btnLog").addEventListener("click", async () => {
  try { await api(state.logging ? "/api/log/stop" : "/api/log/start", { method: "POST" }); }
  catch (e) { $("#logMsg").textContent = `Erro: ${e.message}`; }
});
$("#btnLogs").addEventListener("click", loadLogs);

/* ===================== Modo celular e abas ===================== */
let mobile = false;
let activeTab = store.get("tab", "live");
if (!["live", "chart", "fuel", "dtc", "act", "extra", "log", "conn"].includes(activeTab)) activeTab = "live";

function autoMobile() {
  return matchMedia("(max-width: 700px)").matches ||
         (matchMedia("(pointer: coarse)").matches && innerWidth < 1000);
}

/* No computador (tela larga) o botão não faz sentido: só aparece em tela estreita ou se já estiver no modo celular. */
function updateMobileBtn() {
  $("#btnMobile").classList.toggle("hidden", !mobile && window.innerWidth >= 1000);
}

function applyLayout() {
  document.body.classList.toggle("mobile", mobile);
  requestAnimationFrame(layoutGrid);
  document.querySelectorAll("[data-tab]").forEach((el) =>
    el.classList.toggle("tab-hidden", mobile && el.dataset.tab !== activeTab));
  document.querySelectorAll("#tabbar button").forEach((b) =>
    b.classList.toggle("on", b.dataset.go === activeTab));
  $("#btnMobile").textContent = mobile ? "Modo computador" : "Modo celular";
  updateMobileBtn();
  if (mobile) $("#connCard").open = true;
  requestAnimationFrame(drawChart);   // o canvas precisa ser redesenhado depois de aparecer
}

function setLayoutPref() {
  const pref = store.get("layout", "auto");
  mobile = pref === "mobile" ? true : pref === "desktop" ? false : autoMobile();
  applyLayout();
}

$("#btnMobile").addEventListener("click", () => {
  mobile = !mobile;
  store.set("layout", mobile ? "mobile" : "desktop");
  window.scrollTo(0, 0);
  applyLayout();
});
document.querySelectorAll("#tabbar button").forEach((b) =>
  b.addEventListener("click", () => {
    activeTab = b.dataset.go;
    store.set("tab", activeTab);
    window.scrollTo(0, 0);
    applyLayout();
  }));
window.addEventListener("resize", () => { if (store.get("layout", "auto") === "auto") setLayoutPref(); else updateMobileBtn(); });

/* ===================== Abrir no celular ===================== */
async function loadAccess() {
  const box = $("#phoneBox");
  try {
    const a = await api("/api/access");   // só responde no notebook; no celular dá 403 e o bloco some
    box.classList.remove("hidden");
    if (!a.lan) {
      $("#qr").innerHTML = "";
      $("#phoneUrl").textContent = "Acesso por outros aparelhos desativado (servidor iniciado com --local).";
      $("#phoneOther").textContent = "";
      return;
    }
    if (!a.urls.length) {
      $("#qr").innerHTML = "";
      $("#phoneUrl").textContent = "Nenhuma rede encontrada. Conecte o notebook a um Wi-Fi.";
      return;
    }
    $("#qr").innerHTML = a.qr_svg;
    $("#phoneUrl").textContent = a.urls[0].url;
    $("#phoneOther").textContent = a.urls.length > 1
      ? "Se não abrir, tente outro endereço do notebook: " + a.urls.slice(1).map((u) => u.url).join("  ·  ")
      : "";
  } catch { box.classList.add("hidden"); }
}

$("#btnCopy").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText($("#phoneUrl").textContent);
    $("#btnCopy").textContent = "Copiado";
  } catch { $("#btnCopy").textContent = "Selecione e copie manualmente"; }
  setTimeout(() => ($("#btnCopy").textContent = "Copiar link"), 1800);
});
$("#btnRotate").addEventListener("click", async () => {
  if (!confirm("Gerar um novo código de acesso? Os celulares já autorizados precisarão abrir o novo link.")) return;
  await api("/api/access/rotate", { method: "POST" });
  loadAccess();
});

/* ===================== Seletores com pílula ===================== */
function placeThumb(seg) {
  const inputs = [...seg.querySelectorAll("input")];
  const i = inputs.findIndex((x) => x.checked);
  seg.style.setProperty("--n", inputs.length);
  seg.classList.toggle("none", i < 0);
  if (i >= 0) seg.style.setProperty("--i", i);
}
function initSegs() {
  document.querySelectorAll(".seg").forEach((seg) => {
    placeThumb(seg);
    seg.addEventListener("change", () => placeThumb(seg));
    // só liga a animação depois do primeiro desenho, para a pílula não "voar" ao abrir a página
    requestAnimationFrame(() => requestAnimationFrame(() => seg.classList.add("ready")));
  });
}

/* ===================== Combustível e leitura das correções ===================== */
const ETHANOL = { gasolina: 0.27, mistura: 0.6, etanol: 1.0 };   // fração aproximada de etanol
const TRIM_LIMIT = 10;                                           // % (regra prática, não é limite de fábrica)
const sgn = (v) => (v == null ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(1)}%`);

function avg(key, secs) {
  const a = hist[key];
  if (!a || !a.length) return null;
  const t1 = a[a.length - 1][0];
  let sum = 0, n = 0;
  for (let i = a.length - 1; i >= 0 && t1 - a[i][0] <= secs; i--) { sum += a[i][1]; n++; }
  return n ? sum / n : null;
}

// +1: depois da troca, as correções devem subir; -1: devem descer; 0: não dá para saber o sentido
function expectedDir(f) {
  if (f.anterior && ETHANOL[f.anterior] != null) return ETHANOL[f.tipo] > ETHANOL[f.anterior] ? 1 : -1;
  return f.tipo === "etanol" ? 1 : 0;
}

function trimStatus() {
  const st = avg("stft", 10), lt = avg("ltft", 10);
  if (!state?.connected || (st == null && lt == null)) {
    return { lvl: "none", title: "Correções: sem dados", sub: "",
      text: "Conecte (ou use a simulação) para ver o que as correções de combustível estão indicando." };
  }
  const sub = `STFT ${sgn(st)} · LTFT ${sgn(lt)}`;
  const out = Math.abs(st ?? 0) > TRIM_LIMIT || Math.abs(lt ?? 0) > TRIM_LIMIT;
  if (!out) {
    return { lvl: "ok", title: "Correções normais", sub,
      text: `STFT e LTFT dentro de ±${TRIM_LIMIT}%: a ECU quase não precisa corrigir a injeção.` };
  }
  const big = Math.abs(st ?? 0) >= Math.abs(lt ?? 0) ? st : lt;
  const dir = big > 0 ? 1 : -1;
  const lado = dir > 0 ? "positivas (a ECU está injetando mais combustível)"
                       : "negativas (a ECU está tirando combustível)";
  const f = state.fuel || {};
  if (!f.tipo) {
    return { lvl: "info", title: "Correções fora do normal", sub,
      text: `As correções estão ${lado}, acima de ±${TRIM_LIMIT}%. Informe acima o combustível do último ` +
            "abastecimento para eu saber se isso é só a ECU se adaptando." };
  }
  const motorS = f.motor_s || 0, janelaS = f.janela_s || 1200;
  const mins = Math.floor(motorS / 60), win = Math.round(janelaS / 60);
  const tempo = mins < 1 ? "menos de 1 min" : `${mins} min`;
  const exp = expectedDir(f);
  const causa = dir > 0
    ? "mistura pobre persistente (confira entrada de ar falsa, bicos sujos, pressão de combustível e sensor MAP; veja também o código P0171)"
    : "mistura rica persistente (confira bicos vazando, pressão de combustível e sonda lambda; veja também o código P0172)";
  if (motorS < janelaS) {
    if (exp === 0 || exp === dir) {
      const para = f.anterior ? `de ${f.anterior} para ${f.tipo}` : `para ${f.tipo}`;
      const quando = exp === 0 ? "Pode ser a ECU se adaptando ao abastecimento recente"
                               : `Esperado logo após trocar ${para}`;
      return { lvl: "adapt",
        title: `Readaptando ${f.tipo === "etanol" ? "ao etanol" : f.tipo === "gasolina" ? "à gasolina" : "à mistura"}`,
        sub,
        text: `Correções ${lado}. ${quando}: a ECU precisa reaprender a injeção. Motor ligado há ${tempo} ` +
              `desde o abastecimento. A estimativa é de uns ${win} min de motor para ela se acomodar; se ` +
              "continuar fora do normal depois disso, vale investigar." };
    }
    return { lvl: "warn", title: "Correção em sentido inesperado", sub,
      text: `Depois da troca para ${f.tipo}, o esperado seriam correções ${exp > 0 ? "positivas" : "negativas"}, ` +
            `mas estão ${dir > 0 ? "positivas" : "negativas"}. Pode ser ${causa}.` };
  }
  return { lvl: "warn", title: "Correções altas persistentes", sub,
    text: `Já passaram ${tempo} de motor desde o abastecimento com ${f.tipo} e as correções continuam ${lado}. ` +
          `Pode ser ${causa}. São pontos de partida, não um diagnóstico.` };
}

function renderTrim() {
  const r = trimStatus();
  const chip = $("#trimChip");
  chip.className = `trimchip lvl-${r.lvl}`;
  $(".trim-title", chip).textContent = r.title;
  $(".trim-sub", chip).textContent = r.sub;
  $("#fuelNote").textContent = r.text;
  const now = $("#sigNow");
  if (now) {
    now.className = `signow lvl-${r.lvl}`;
    now.innerHTML = `<b>Agora: ${esc(r.title)}</b>${esc(r.text)}`;
  }
}

function updateFuelUI() {
  const f = state?.fuel || {};
  const seg = $("#fuelSeg");
  seg.dataset.value = f.tipo || "";
  document.querySelectorAll("input[name=fuel]").forEach((i) => { i.checked = i.value === f.tipo; });
  placeThumb(seg);
  const since = $("#fuelSince");
  if (!f.tipo) {
    since.textContent = "Escolha o combustível do último abastecimento";
  } else {
    const m = Math.floor((f.motor_s || 0) / 60);
    since.textContent = `Informado em ${fdate(f.desde)} · motor ligado ${m < 1 ? "menos de 1 min" : m + " min"} desde então`;
  }
}

async function onFuelPick(ev) {
  let err = "";
  try {
    const f = await api("/api/fuel", { method: "POST", body: JSON.stringify({ tipo: ev.target.value }) });
    if (state) state.fuel = f;
  } catch (e) { err = `Não consegui salvar o combustível: ${e.message}`; }
  updateFuelUI();
  renderTrim();
  if (err) $("#fuelNote").textContent = err;
}

async function loadFuel() {   // atualiza o tempo de motor desde o abastecimento
  if (!state) return;
  try { state.fuel = await api("/api/fuel"); updateFuelUI(); renderTrim(); } catch { /* ignora */ }
}

/* ===================== Explicação do sinal (seção Histórico) ===================== */
function renderSigInfo() {
  const box = $("#sigInfo");
  const info = state?.info?.[selected];
  if (!info) { box.innerHTML = ""; return; }
  const isTrim = selected === "stft" || selected === "ltft";
  box.innerHTML =
    `<h3>${esc(info.titulo)}</h3>` +
    info.texto.map((p) => `<p>${esc(p)}</p>`).join("") +
    (info.flex ? `<p class="flexnote"><b>No carro flex:</b> ${esc(info.flex)}</p>` : "") +
    (isTrim ? '<div id="sigNow" class="signow"></div>' : "");
  renderTrim();
}

document.querySelectorAll("input[name=fuel]").forEach((i) => i.addEventListener("change", onFuelPick));
$("#trimChip").addEventListener("click", () => { selectSignal("ltft"); showChartIfMobile(); });
$("#fuelNote").addEventListener("click", (e) => e.currentTarget.classList.toggle("open"));
setInterval(renderTrim, 1000);
setInterval(loadFuel, 15000);

/* ===================== Início ===================== */
makeGauge($("#gRpm"), {
  key: "rpm", label: "ROTAÇÃO", unit: "rpm", min: 0, max: 7000, major: 1000, red: 6000,
  tick: (v) => v / 1000,
});
makeGauge($("#gSpeed"), {
  key: "speed", label: "VELOCIDADE", unit: "km/h", min: 0, max: 180, major: 20,
});
document.querySelectorAll(".gauge").forEach((el) =>
  el.addEventListener("click", () => { selectSignal(el.dataset.key); showChartIfMobile(); }));
initSegs();
window.addEventListener("resize", drawChart);
setLayoutPref();
loadAccess();
loadConsCfg();
loadAuthor();
requestAnimationFrame(animate);
connectWS();

/* ===================== ECU (selo no topo e cartão) ===================== */
function ecuBadge() {
  const e = state?.ecu || { status: "desconectado" };
  const b = $("#ecuBadge");
  const st = !state?.connected ? "off" : e.status === "ok" ? "ok"
           : e.status === "identificando" ? "busy" : "idle";
  b.className = `ecu-badge st-${st}`;
  const proto = e.protocolo_ativo || e.protocolo || state?.protocol || "";
  $(".ecu-main", b).textContent = !state?.connected ? "ECU: desconectada"
    : e.status === "identificando" ? "ECU: identificando..."
    : e.status === "ok" ? `ECU: ${e.modelo || e.id_ascii || "identificada"}` : "ECU: não identificada";
  $(".ecu-sub", b).textContent = state?.connected && proto && proto !== "-" ? String(proto).replace(/^ISO /, "") : "";
}

const CAR_SVG = (cor) => `<svg viewBox="0 0 220 110" role="img" aria-label="Ilustração de carro">
  <ellipse cx="110" cy="98" rx="92" ry="6" fill="rgba(0,0,0,.35)"/>
  <path d="M18 78 L18 64 Q18 56 28 54 L56 50 L76 28 Q80 24 88 24 L138 24 Q146 24 152 30 L170 50 L196 56 Q204 58 204 68 L204 78 Z"
        fill="${cor}" stroke="rgba(255,255,255,.25)" stroke-width="1.5"/>
  <path d="M82 30 L132 30 L158 50 L66 50 Z" fill="rgba(180,215,255,.55)"/>
  <line x1="112" y1="30" x2="112" y2="50" stroke="${cor}" stroke-width="3"/>
  <circle cx="60" cy="80" r="15" fill="#10151d" stroke="#8c9bb0" stroke-width="3"/><circle cx="60" cy="80" r="5" fill="#8c9bb0"/>
  <circle cx="162" cy="80" r="15" fill="#10151d" stroke="#8c9bb0" stroke-width="3"/><circle cx="162" cy="80" r="5" fill="#8c9bb0"/>
</svg>`;

/* Selo da marca: monograma na cor da marca. Se existir frontend/logos/<marca>.svg|png (arquivo seu), usa o logotipo. */
const slugOf = (m) => m.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-");
const monogram = (m, cor) => `<span class="mono" style="background:${cor || "#55657a"}">${esc(m[0].toUpperCase())}</span>`;
function brandChip(marca, cor) {
  const chip = $("#brandChip");
  chip.classList.toggle("hidden", !marca || !state?.connected);
  if (!marca || chip.dataset.key === `${marca}|${cor}`) return;
  chip.dataset.key = `${marca}|${cor}`;
  chip.innerHTML = `${monogram(marca, cor)}<span>${esc(marca)}</span>`;
  const img = new Image(); img.alt = marca;
  img.onload = () => { chip.firstElementChild.replaceWith(img); };
  img.src = `/api/logo/${encodeURIComponent(marca)}`;
}

function renderVehicle() {
  const v = state?.vehicle, card = $("#vehCard");
  const show = !!state?.connected && v && v.status !== "desconectado";
  card.classList.toggle("hidden", !show);
  if (!show) return;
  const marca = v.marca || "";
  const title = v.manual || [marca, v.modelo].filter(Boolean).join(" ") || "Veículo não identificado";
  const key = `${marca}|${v.cor}`;
  const art = $("#vehArt");
  if (art.dataset.key !== key) {
    art.dataset.key = key;
    art.innerHTML = CAR_SVG(v.cor || "#55657a");
    if (marca) {   // logotipo opcional: coloque frontend/logos/<marca>.svg (ou .png); senão fica só o nome
      const img = new Image();
      img.className = "veh-logo"; img.alt = marca;
      img.onload = () => { art.prepend(img); };
      img.src = `/api/logo/${encodeURIComponent(marca)}`;
    }
    art.insertAdjacentHTML("beforeend", marca ? `<span class="tag brand-tag">${monogram(marca, v.cor)}${esc(marca)}</span>` : "");
  }
  brandChip(marca, v.cor);
  const sel = $("#vehProfile");
  if (sel.dataset.n !== String(v.perfis.length)) {
    sel.dataset.n = String(v.perfis.length);
    sel.innerHTML = v.perfis.map((p) => `<option value="${p.id}">${esc(p.nome)}</option>`).join("");
  }
  if (document.activeElement !== sel) sel.value = v.perfil.id;
  $("#vehProfileWhy").textContent = `${v.perfil.cilindrada_l.toLocaleString("pt-BR")} L, ${v.perfil.cilindros} cil. · ${v.perfil_origem}. ` +
    `Valores típicos do segmento, não medidos neste carro.${v.perfil.nota ? " " + v.perfil.nota : ""}`;
  $("#vehName").textContent = title;
  const meta = [v.ano ? `ano-modelo ${v.ano}` : null, v.familia, v.ecu ? `central ${v.ecu}` : null,
                v.vin ? `VIN ${v.vin}` : null, v.fonte ? `marca por: ${v.fonte}` : null].filter(Boolean);
  $("#vehMeta").textContent = meta.join(" · ");
  $("#vehNote").textContent = v.nota || "";
  if (document.activeElement !== $("#vehInput")) $("#vehInput").value = v.manual || "";
}

$("#vehProfile").addEventListener("change", async () => {
  try {
    state.vehicle = await api("/api/vehicle", { method: "POST", body: JSON.stringify({ perfil: $("#vehProfile").value }) });
    renderVehicle(); loadConsCfg();
  } catch (e) { $("#vehNote").textContent = `Não salvei: ${e.message}`; }
});

$("#vehForm").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  try { state.vehicle = await api("/api/vehicle", { method: "POST", body: JSON.stringify({ nome: $("#vehInput").value }) }); renderVehicle(); }
  catch (e) { $("#vehNote").textContent = `Não salvei: ${e.message}`; }
});

async function loadAuthor() {
  try { const a = await api("/api/about"); $("#author").textContent = a.autor || "(defina seu nome no arquivo autor.txt)";
    if (a.versao) $("#appVer").textContent = `v${a.versao}`; }
  catch { /* ignora */ }
}

function applyActuatorsFlag() {
  const hab = !!state?.actuators?.habilitado;
  ["#actCard", "#actTitle"].forEach((s) => $(s).classList.toggle("hidden", !hab));
  document.querySelector('#tabbar [data-go="act"]').classList.toggle("hidden", !hab);
  $("#tabbar").style.setProperty("--tabs", hab ? 8 : 7);
  if (!hab && activeTab === "act") { activeTab = "live"; applyLayout(); }
}

function renderEcu() {
  applyActuatorsFlag();
  renderVehicle();
  ecuBadge();
  const e = state?.ecu || {};
  const card = $("#ecuCard");
  card.classList.toggle("hidden", !state?.connected);
  if (!state?.connected) return;
  const lbl = { ok: "identificada", identificando: "identificando...", desconhecida: "não identificada" }[e.status] || e.status;
  $("#ecuStatus").textContent = lbl;
  const rows = [
    ["Modelo", e.modelo || "—"],
    ["Protocolo ativo", e.protocolo_ativo || e.protocolo || "—"],
    ["Identificação", e.id_ascii || "—"],
    ["VIN", e.vin || "—"],
    ["Lida por", e.fonte || "—"],
  ];
  $("#ecuKv").innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join("");
  const av = [...(e.avisos || [])];
  if (e.simulado) av.unshift("Identificação simulada: não veio de uma central de verdade.");
  $("#ecuWarn").innerHTML = av.map(esc).join("<br>");
  $("#btnEcu").disabled = e.status === "identificando";
}

$("#ecuBadge").addEventListener("click", () => {
  if (mobile) { activeTab = "conn"; store.set("tab", activeTab); applyLayout(); }
  const c = $("#ecuCard");
  if (!c.classList.contains("hidden")) c.scrollIntoView({ behavior: "smooth", block: "center" });
});
$("#btnEcu").addEventListener("click", async () => {
  $("#btnEcu").disabled = true;
  try { await api("/api/ecu-info/refresh", { method: "POST" }); } catch (e) { $("#ecuWarn").textContent = e.message; }
  try { state.ecu = await api("/api/ecu-info"); } catch { /* ignora */ }
  renderEcu();
});

/* ===================== Consumo ===================== */
let consCfg = null;
const KML = (v) => (v == null ? "—" : v.toFixed(1).replace(".", ","));
const dec1 = (v, n = 1) => (v == null ? "—" : Number(v).toFixed(n).replace(".", ","));
const STX = { ok: "dentro do esperado", atencao: "um pouco abaixo do esperado", ruim: "bem abaixo do esperado", sem_dado: "" };

function setSt(id, st, dev, cardId) {
  const el = $("#" + id);
  el.textContent = st && st !== "sem_dado"
    ? `${STX[st]}${dev != null ? ` (${dev > 0 ? "+" : ""}${dev}% frente ao esperado)` : ""}` : "";
  $("#" + cardId).className = `cons-card st-${st || "sem_dado"}`;
}

function renderCons(c) {
  if (!c) return;
  const i = c.inst, v = c.viagem, a = c.acumulado, x = c.esperado;
  $("#inKml").textContent = KML(i.kml);
  $("#inLh").textContent = dec1(i.lh, 1);
  $("#inNote").textContent = i.corte ? "· corte de injeção (estimado)" : i.parado && i.lh != null ? "· parado: veja os L/h" : "";
  setSt("inSt", i.status, i.desvio_pct, "cInst");
  $("#avKml").textContent = KML(v.kml);
  $("#avKm").textContent = dec1(v.km, 2);
  $("#avL").textContent = dec1(v.litros, 2);
  $("#avT").textContent = `${Math.round(v.tempo_s / 60)} min`;
  const nome = { gasolina: "gasolina", etanol: "etanol", mistura: "mistura", nao_informado: "não informado" }[a.combustivel] || a.combustivel;
  $("#acFuel").textContent = nome;
  $("#acKml").textContent = KML(a.kml);
  $("#acKm").textContent = dec1(a.km, 1);
  setSt("avSt", v.status, v.desvio_pct, "cAvg");
  $("#exKml").textContent = KML(x.kml);
  $("#exWhy").textContent = `${x.combustivel}${x.assumido ? " (assumido)" : ""} · ${x.condicao}${x.auto ? " (automático)" : ""}`;
  const ref = x.kml, scale = ref * 2 || 1;
  $("#cmpNow").style.left = `calc(${Math.min(100, ((i.kml ?? v.kml ?? 0) / scale) * 100)}% - 1px)`;
  $("#exSt").textContent = i.kml == null && v.kml == null ? "" : "marca cinza = esperado · marca azul = agora";
  $("#cExp").className = "cons-card";

  const ORI = { "ECU": "o-ecu", calculado: "o-calc", estimado: "o-est", informado: "o-inf", assumido: "o-est" };
  $("#consSrc").innerHTML = c.fontes.map((f) =>
    `<li><span class="origin ${ORI[f.origem] || ""}">${esc(f.origem)}</span><span class="why"><b>${esc(f.item)}.</b> ${esc(f.texto)}</span></li>`).join("");
  $("#consWarn").innerHTML = (c.avisos || []).map(esc).join("<br>");
  const aux = [["Nível do tanque", latest.fuel_level, "%", 0], ["Pressão do combustível", latest.fuel_pressure, "kPa", 0],
               ["STFT", latest.stft, "%", 1], ["LTFT", latest.ltft, "%", 1], ["Mistura comandada (φ)", latest.eqratio, "", 2]];
  $("#consAux").innerHTML = aux.map(([n, val, u, d]) =>
    `<div>${n} <small>${val == null ? "(sem dados)" : "(ECU)"}</small><b>${val == null ? "—" : fmt(val, d) + (u ? " " + u : "")}</b></div>`).join("");
}

function consModeText() {
  $("#consMode").textContent = state?.mode === "sim" ? "dados da simulação" : "dados do carro";
}

async function loadConsCfg() {
  try {
    const j = await api("/api/consumption");
    consCfg = j.config;
    fillCfg(j.config);
    renderCons(j.atual);
  } catch { /* ignora */ }
}
function fillCfg(c) {
  const m = { rGC: c.ref.gasolina.cidade, rGE: c.ref.gasolina.estrada, rEC: c.ref.etanol.cidade, rEE: c.ref.etanol.estrada,
              rMC: c.ref.mistura.cidade, rME: c.ref.mistura.estrada, cCond: c.condicao, cLim: c.limite_estrada_kmh,
              cCil: c.cilindrada_l, cVe: c.ve, cFat: c.fator };
  for (const [id, v] of Object.entries(m)) $("#" + id).value = v;
}
$("#btnConsCfg").addEventListener("click", () => {
  const f = $("#consCfg");
  f.classList.toggle("hidden");
  if (!f.classList.contains("hidden") && consCfg) fillCfg(consCfg);
});
$("#consCfg").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const n = (id) => Number($("#" + id).value);
  const body = { ref: { gasolina: { cidade: n("rGC"), estrada: n("rGE") }, etanol: { cidade: n("rEC"), estrada: n("rEE") },
                        mistura: { cidade: n("rMC"), estrada: n("rME") } },
                 condicao: $("#cCond").value, limite_estrada_kmh: n("cLim"), cilindrada_l: n("cCil"), ve: n("cVe"), fator: n("cFat") };
  try {
    const r = await api("/api/consumption/config", { method: "POST", body: JSON.stringify(body) });
    consCfg = r.config;
    $("#consMsg").textContent = "Configuração salva.";
    $("#consCfg").classList.add("hidden");
  } catch (e) { $("#consMsg").textContent = `Não salvei: ${e.message}`; }
});
$("#btnConsDef").addEventListener("click", async () => {
  if (!confirm("Voltar referências e calibração aos valores iniciais?")) return;
  const r = await api("/api/consumption/config/defaults", { method: "POST" });
  consCfg = r.config; fillCfg(r.config);
  $("#consMsg").textContent = "Valores iniciais restaurados.";
});
$("#btnTripReset").addEventListener("click", async () => {
  if (!confirm("Zerar a média da viagem? O acumulado do combustível é mantido.")) return;
  try { await api("/api/consumption/reset", { method: "POST" }); $("#consMsg").textContent = "Viagem zerada."; }
  catch (e) { $("#consMsg").textContent = `Erro: ${e.message}`; }
});

/* ===================== Testes seguros (atuadores) ===================== */
let actRunning = false, actTimer = null;

function actState() {
  const connected = !!state?.connected;
  const rpm = latest.rpm;
  const run = rpm != null && rpm > 0;
  const lock = $("#actLock");
  let msg = "";
  if (!connected) msg = "Conecte (ou use a simulação) para liberar os testes.";
  else if (state.actuators && state.actuators.liberado === false) msg = state.actuators.motivo;
  else if (rpm == null) msg = "Sem leitura de RPM: por segurança os testes ficam bloqueados.";
  else if (run) msg = `Motor ligado (RPM ${Math.round(rpm)}): testes bloqueados. Desligue o motor e deixe só a meia-chave ligada.`;
  lock.textContent = msg;
  lock.classList.toggle("hidden", !msg);
  const tag = $("#actRpm");
  tag.textContent = rpm == null ? "RPM —" : `RPM ${Math.round(rpm)}`;
  tag.className = `tag ${run ? "rec" : rpm === 0 ? "done" : ""}`;
  document.querySelectorAll(".act-btn").forEach((b) => { b.disabled = !connected || rpm == null || run || actRunning || state?.actuators?.liberado === false; });
  $("#actSimRow").hidden = !(connected && state.mode === "sim");
  const on = latest.rpm > 0;
  $("#btnSimEngine").textContent = on ? "Simulação: desligar motor" : "Simulação: ligar motor";
}

function addActLog(p) {
  const ol = $("#actLog");
  if (ol.firstElementChild?.classList.contains("muted")) ol.innerHTML = "";
  const li = document.createElement("li");
  if (!p.ok) li.className = "bad";
  li.innerHTML = `<span class="t">${p.t.toFixed(1)} s</span><span><span class="tx">${esc(p.tx)}</span> → ` +
    `<span class="rx">${esc(p.rx)}</span><br><span class="rx">${esc(p.texto)}</span></span>`;
  ol.appendChild(li);
  ol.scrollTop = ol.scrollHeight;
}

function actEvent(ev) {
  if (ev.fase === "preparando") {
    $("#actLog").innerHTML = "";
    $("#actProg").classList.remove("hidden");
    $("#actProgName").textContent = `${ev.nome} · preparando...`;
    $("#actBar").style.width = "0%";
    $("#actCount").textContent = "—";
  } else if (ev.fase === "passo") {
    addActLog(ev.passo);
  } else if (ev.fase === "ativo") {
    const t0 = performance.now(), dur = (ev.duracao_s || 5) * 1000;
    $("#actProgName").textContent = `${ev.nome} · ACIONADO`;
    clearInterval(actTimer);
    actTimer = setInterval(() => {
      const f = Math.min(1, (performance.now() - t0) / dur);
      $("#actBar").style.width = `${f * 100}%`;
      $("#actCount").textContent = `${Math.max(0, (dur / 1000) * (1 - f)).toFixed(1).replace(".", ",")} s`;
      if (f >= 1) clearInterval(actTimer);
    }, 50);
  } else if (ev.fase === "retornando") {
    clearInterval(actTimer);
    $("#actBar").style.width = "100%";
    $("#actProgName").textContent = "Devolvendo o controle à central...";
    $("#actCount").textContent = "0,0 s";
  } else if (ev.fase === "fim") {
    clearInterval(actTimer);
    $("#actProg").classList.add("hidden");
  }
}

function buildActIds() {
  const host = $("#actIds");
  if (host.childElementCount || !state?.actuators) return;
  host.innerHTML = state.actuators.itens.map((a) =>
    `<label>${esc(a.nome)}<select data-act-id="${a.chave}">${a.ids.map((i, k) =>
      `<option value="${i}">${i}${k === 0 ? " (padrão)" : " (alternativo)"}</option>`).join("")}</select></label>`).join("");
}

async function runAct(key) {
  const name = state.actuators.itens.find((a) => a.chave === key).nome;
  const idSel = document.querySelector(`[data-act-id="${key}"]`);
  const id = idSel ? idSel.value : undefined;
  if (!confirm(`Testar: ${name}\n\nConfirme que o motor está DESLIGADO (só ignição ligada). O componente será acionado por até 5 segundos e depois devolvido à central.`)) return;
  actRunning = true; actState();
  const res = $("#actResult");
  res.classList.add("hidden");
  try {
    const r = await api("/api/actuator-test", { method: "POST", body: JSON.stringify({ atuador: key, id_local: id }) });
    res.textContent = `${r.ok ? "Concluído" : "Não concluído"}: ${r.mensagem || ""}` +
      (r.ok && !r.mensagem ? ` ${name} acionado por ${r.duracao_s} s e controle devolvido à central.` : "");
    res.classList.toggle("bad", !r.ok);
    if (r.log && !$("#actLog").children.length) r.log.forEach(addActLog);
  } catch (e) {
    res.textContent = `Bloqueado ou com erro: ${e.message}`;
    res.classList.add("bad");
  } finally {
    res.classList.remove("hidden");
    actRunning = false;
    clearInterval(actTimer);
    $("#actProg").classList.add("hidden");
    actState();
  }
}
document.querySelectorAll(".act-btn").forEach((b) => b.addEventListener("click", () => runAct(b.dataset.act)));
$("#btnActStop").addEventListener("click", () => api("/api/actuator-test/stop", { method: "POST" }).catch(() => {}));
$("#btnSimEngine").addEventListener("click", async () => {
  try { await api("/api/sim/engine", { method: "POST", body: JSON.stringify({ on: !(latest.rpm > 0) }) }); } catch { /* ignora */ }
});
