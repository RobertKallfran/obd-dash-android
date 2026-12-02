// Monta a pasta www/ (o que vai dentro do APK): painel do computador + motor JS + pequenos ajustes para o celular.
// Uso: node tools/build.mjs
import { cpSync, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const www = join(root, "www");
rmSync(www, { recursive: true, force: true });
mkdirSync(www, { recursive: true });

cpSync(join(root, "frontend"), www, { recursive: true });
cpSync(join(root, "engine"), join(www, "engine"), { recursive: true });
cpSync(join(root, "shim.js"), join(www, "shim.js"));
// Núcleo do Capacitor (define Capacitor.registerPlugin). Sem ele, os plugins nativos (Bluetooth, arquivos, tela acesa) não existem na página.
const capCore = join(root, "node_modules", "@capacitor", "core", "dist", "capacitor.js");
if (!existsSync(capCore)) throw new Error("build: rode 'npm install' antes (falta @capacitor/core)");
cpSync(capCore, join(www, "capacitor-core.js"));
cpSync(join(root, "android-extra", "hud-android.js"), join(www, "hud-android.js"));

/** Troca um trecho por outro e FALHA o build se o trecho não existir (assim um painel novo não passa em silêncio). */
function patch(file, pairs) {
  let s = readFileSync(join(www, file), "utf8");
  for (const [from, to, all] of pairs) {
    if (!s.includes(from)) throw new Error(`build: trecho não encontrado em ${file}: ${from.slice(0, 70)}`);
    s = all ? s.split(from).join(to) : s.replace(from, () => to);
  }
  writeFileSync(join(www, file), s);
}

const author = (existsSync(join(root, "autor.txt")) ? readFileSync(join(root, "autor.txt"), "utf8") : "").split(/\r?\n/)[0].trim();
const logosDir = join(www, "logos");
const logos = existsSync(logosDir) ? readdirSync(logosDir).filter((f) => /\.(png|svg|webp|jpe?g)$/i.test(f)) : [];
writeFileSync(join(www, "config.js"), `window.OBD_AUTHOR=${JSON.stringify(author)};window.OBD_LOGOS=${JSON.stringify(logos)};\n`);

patch("index.html", [
  ["<body>", '<body class="app">'],
  ['<script src="app.js"></script>', '<script src="capacitor-core.js"></script>\n  <script src="config.js"></script>\n  <script src="shim.js"></script>\n  <script src="hud-android.js"></script>\n  <script src="app.js"></script>'],
  ["<label>Porta\n            <select id=\"port\"><option value=\"\">Automática</option></select>\n          </label>",
   '<label>Adaptador Bluetooth\n            <select id="port"><option value="">Toque em Atualizar…</option></select>\n          </label>'],
  ['title="Atualizar lista de portas">Atualizar', 'title="Procurar adaptadores Bluetooth (leva uns 12 segundos)">Atualizar'],
  ['<label>Baud\n            <input id="baud" type="number" placeholder="auto" min="1200" step="100">\n          </label>',
   '<label>Ou digite o endereço\n            <input id="btMac" type="text" placeholder="66:1E:11:AB:CD:EF" autocomplete="off" autocapitalize="characters">\n          </label>\n          <input id="baud" type="hidden">\n'
   + '          <p class="small muted bt-help">Pareie o adaptador antes em Configurações > Bluetooth do Android (senha 1234 ou 0000) e plugue-o no carro. '
   + 'Depois toque em Atualizar e escolha-o. Se ele não aparecer, digite o endereço que o Android mostra nos detalhes do aparelho.</p>'],
]);

patch("extras.js", [
  ['hudOn = true; hud.classList.remove("hidden");', 'hudOn = true; window.__obdFocus = "hud"; hud.classList.remove("hidden");'],
  ['hudOn = false; hud.classList.add("hidden");', 'hudOn = false; window.__obdFocus = ""; hud.classList.add("hidden");'],
  ['$("#hudBar").dataset.hot = (data.rpm || 0) > 5500 ? "1" : "";', '$("#hudBar").dataset.hot = (data.rpm || 0) > 5500 ? "1" : "";\n    if (window.hudHook) window.hudHook(data);'],
]);

patch("app.js", [
  ['sel.innerHTML = \'<option value="">Automática</option>\' +\n      ports.map((p) => `<option value="${p.device}">${p.device} - ${p.desc}</option>`).join("");',
   'sel.innerHTML = \'<option value="">Escolha o adaptador…</option>\' +\n      ports.map((p) => `<option value="${p.device}">${p.desc} (${p.device})</option>`).join("");'],
  ["async function loadPorts() {\n  try {",
   'async function loadPorts() {\n  $("#port").innerHTML = \'<option value="">Procurando dispositivos…</option>\'; $("#btnPorts").disabled = true;\n  try {'],
  ['} catch { /* lista fica só com "Automática" */ }',
   `} catch (e) { $("#port").innerHTML = '<option value="">Nenhum dispositivo encontrado</option>'; $("#connError").textContent = "Não consegui procurar dispositivos Bluetooth (" + e.message + "). Ligue a Localização do celular e tente de novo, ou digite o endereço MAC do adaptador no campo abaixo e toque em Conectar."; $("#connError").classList.remove("hidden"); }
  finally { $("#btnPorts").disabled = false; }`],
  ['port: $("#port").value || null,', 'port: $("#port").value || ($("#btMac").value.trim().toUpperCase() || null),'],
  ["img.src = `/api/logo/${encodeURIComponent(marca)}`;", "img.src = window.logoUrl(marca);", true],
]);

writeFileSync(join(www, "style.css"), readFileSync(join(www, "style.css"), "utf8") + `
/* ===================== App Android ===================== */
body.app { padding-top: env(safe-area-inset-top); padding-bottom: env(safe-area-inset-bottom); -webkit-tap-highlight-color: transparent; }
body.app #phoneBox, body.app #btnMobile { display: none !important; }
body.app .bt-help { margin: 4px 0 0; grid-column: 1 / -1; }
body.app .tabbar { padding-bottom: env(safe-area-inset-bottom); }
body.app .alert-bar { padding-top: calc(10px + env(safe-area-inset-top)); }
`);

writeFileSync(join(www, "style.css"), readFileSync(join(www, "style.css"), "utf8") + readFileSync(join(root, "android-extra", "hud-android.css"), "utf8"));

console.log(`www pronto: ${readdirSync(www).length} itens, ${logos.length} logotipo(s), autor "${author}"`);
