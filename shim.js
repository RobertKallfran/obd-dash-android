/* Ponte entre o painel (que fala com um servidor) e o motor que roda dentro do celular.
   Carrega ANTES do app.js: troca fetch("/api/...") e WebSocket("/ws") por chamadas ao motor local. */
(() => {
  "use strict";
  window.OBD_APP = true;
  let engine = null;
  const ready = import("./engine/boot.js").then((m) => (engine = m.boot(window.OBD_AUTHOR || ""))).catch((e) => {
    console.error("motor não iniciou", e);
    document.addEventListener("DOMContentLoaded", () => {
      const p = document.createElement("p");
      p.style.cssText = "padding:16px;color:#ff6b6b;font:15px system-ui";
      p.textContent = "Não consegui iniciar o motor do app: " + (e?.message || e);
      document.body.prepend(p);
    });
    throw e;
  });

  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init = {}) => {
    const raw = typeof input === "string" ? input : input.url;
    const path = raw.replace(/^https?:\/\/[^/]+/, "");
    if (!path.startsWith("/api/")) return realFetch(input, init);
    await ready;
    const { status, body } = await engine.handle(init.method || "GET", path, init.body || "");
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  };

  class LocalSocket {
    constructor() {
      this.readyState = 0; this._off = null;
      ready.then(() => {
        if (this.readyState === 3) return;
        this.readyState = 1; this.onopen?.({});
        this._off = engine.manager.addClient((frame) => this.onmessage?.({ data: JSON.stringify(frame) }));
      }).catch(() => { this.readyState = 3; this.onclose?.({}); });
    }
    send() {}
    close() { this.readyState = 3; this._off?.(); this.onclose?.({}); }
  }
  const NativeWS = window.WebSocket;
  window.WebSocket = function (url, ...rest) { return /\/ws$/.test(String(url)) ? new LocalSocket() : new NativeWS(url, ...rest); };
  window.WebSocket.OPEN = 1; window.WebSocket.CLOSED = 3;

  /* Logotipos: o arquivo é procurado na lista gerada no build (pasta logos/), com a mesma regra de nomes do computador. */
  const slug = (t) => String(t).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  window.logoUrl = (marca) => {
    const alvo = slug(marca), lista = window.OBD_LOGOS || [];
    const nome = (f) => { let n = slug(f.replace(/\.[^.]+$/, "")); for (const s of ["-logo", "-logotipo", "-logomarca", "-symbol", "-simbolo"]) if (n.endsWith(s)) n = n.slice(0, -s.length); return n; };
    const achados = lista.filter((f) => nome(f) === alvo).sort((a, b) => Number(!a.endsWith(".svg")) - Number(!b.endsWith(".svg")) || a.localeCompare(b));
    return achados.length ? "logos/" + encodeURIComponent(achados[0]) : "data:,";
  };

  /* Downloads (CSV da gravação, relatório): no Android não existe "baixar"; abrimos a folha de compartilhar. */
  document.addEventListener("click", async (ev) => {
    const a = ev.target.closest?.("a[download], a[href^='/api/logs/']");
    if (!a) return;
    const href = a.getAttribute("href") || "";
    if (!href.startsWith("/api/logs/") && !href.startsWith("blob:")) return;
    ev.preventDefault();
    await ready;
    try {
      if (href.startsWith("/api/logs/")) await engine.shareLog(decodeURIComponent(href.slice("/api/logs/".length)));
      else await engine.shareText(a.getAttribute("download") || "arquivo.html", await (await realFetch(href)).text());
    } catch (e) { alert("Não consegui compartilhar o arquivo: " + (e?.message || e)); }
  }, true);
  window.open = () => null;   // o relatório cai no caminho "baixar arquivo", que vira compartilhar
})();
