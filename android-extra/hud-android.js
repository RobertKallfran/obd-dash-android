/* HUD do app: cor da rotação por faixa + indicador de marcha com pontinho de troca. Só existe no Android. */
(function () {
  let mod = null, est = null, lastGear = null;
  const KEY = "obd.gear.centers.v1";
  import("./engine/gear.js").then((m) => {
    mod = m;
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(KEY) || "null"); } catch { /* sem armazenamento */ }
    est = new m.GearEstimator(saved);
  }).catch(() => {});

  function build() {
    const bar = document.querySelector(".hud-rpmbar");
    if (!bar || document.getElementById("hudGear")) return;
    bar.style.background = "linear-gradient(90deg, rgba(74,163,255,.28) 0 17%, rgba(52,211,160,.28) 17% 36%, rgba(182,224,74,.28) 36% 50%, rgba(255,210,63,.28) 50% 64%, rgba(255,154,46,.28) 64% 79%, rgba(255,77,77,.32) 79%)";
    const box = document.createElement("div");
    box.className = "hud-gear";
    box.innerHTML = '<i id="hudDot" class="hud-dot"></i><button id="hudGear" type="button" aria-label="Marcha estimada (toque para corrigir)">–</button><span id="hudHint"></span>'
      + '<div id="hudPick" class="hud-pick hidden"><small>Qual é a marcha agora?</small><div>'
      + [1, 2, 3, 4, 5, 6].map((n) => `<button type="button" data-g="${n}">${n}</button>`).join("") + '<button type="button" data-g="0">↺</button></div></div>';
    bar.after(box);
    const pick = box.querySelector("#hudPick");
    box.querySelector("#hudGear").addEventListener("click", () => { pick.classList.toggle("hidden"); clearTimeout(build.t); build.t = setTimeout(() => pick.classList.add("hidden"), 6000); });
    pick.addEventListener("click", (e) => {
      const g = e.target.dataset && e.target.dataset.g; if (g == null) return;
      if (g === "0") { est = new mod.GearEstimator(); try { localStorage.removeItem(KEY); } catch { /* ok */ } }
      else est.setGear(+g, build.rpm, build.speed);
      save(); pick.classList.add("hidden");
    });
  }
  function save() { if (est && est.dirty) { est.dirty = false; try { localStorage.setItem(KEY, JSON.stringify(est.centers.map((c) => +c.toFixed(2)))); } catch { /* ok */ } } }
  let lastSave = 0;

  window.hudHook = function (data) {
    build();
    const rpm = data.rpm || 0, speed = data.speed || 0;
    build.rpm = rpm; build.speed = speed;
    if (!mod) return;
    const col = mod.rpmColor(rpm);
    const bar = document.getElementById("hudBar");
    bar.style.background = col; bar.style.boxShadow = rpm >= 5500 ? "0 0 18px " + col : "none";
    bar.classList.toggle("blink", rpm >= 6000);
    document.getElementById("hudRpm").style.color = col;
    const r = est.update(rpm, speed);
    const g = document.getElementById("hudGear"), dot = document.getElementById("hudDot"), hint = document.getElementById("hudHint");
    g.textContent = r.gear || "–";
    g.style.color = r.gear ? col : "#3fa985";
    g.style.opacity = r.shifting ? ".45" : "1";
    dot.classList.toggle("on", r.shifting);
    hint.textContent = r.hint === "up" ? "▲ subir" : r.hint === "down" ? "▼ reduzir" : "";
    hint.className = r.hint ? "hint-" + r.hint : "";
    if (r.gear !== lastGear) { lastGear = r.gear; if (r.gear && navigator.vibrate) navigator.vibrate(25); }
    if (Date.now() - lastSave > 10000) { lastSave = Date.now(); save(); }
  };
})();
