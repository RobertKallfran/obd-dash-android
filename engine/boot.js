/** Liga o motor à plataforma Android: arquivos, compartilhar, tela sempre acesa. */
import { Manager, makeRouter } from "./backend.js";

const cap = () => globalThis.Capacitor;
const plug = (n) => cap()?.registerPlugin?.(n);
const b64 = (text) => btoa(unescape(encodeURIComponent(text)));

export function boot(author = "") {
  const FS = plug("Filesystem"), Share = plug("Share"), KeepAwake = plug("KeepAwake");
  const DIR = "DATA", FOLDER = "logs";
  let awake = false;

  const platform = {
    async saveLog(name, text) {
      if (!FS) return;
      await FS.writeFile({ path: `${FOLDER}/${name}`, data: b64(text), directory: DIR, recursive: true });
    },
    async listLogs() {
      if (!FS) return [];
      try { const r = await FS.readdir({ path: FOLDER, directory: DIR }); return r.files.map((f) => f.name || f).filter((n) => n.endsWith(".csv")); }
      catch { return []; }
    },
    keepAwake(on) {
      if (on === awake) return; awake = on;
      try { on ? KeepAwake?.keepAwake() : KeepAwake?.allowSleep(); } catch { /* ok */ }
    },
  };

  const manager = new Manager(platform);
  const handle = makeRouter(manager, { author });
  manager.connect({ mode: "sim" }).then(() => manager.start());

  async function shareFile(name, path, directory, title) {
    const { uri } = await FS.getUri({ path, directory });
    await Share.share({ title, url: uri, dialogTitle: "Compartilhar" });
  }
  return {
    manager, handle,
    async shareLog(name) { await shareFile(name, `${FOLDER}/${name}`, DIR, name); },
    async shareText(name, text) {
      await FS.writeFile({ path: `export/${name}`, data: b64(text), directory: "CACHE", recursive: true });
      await shareFile(name, `export/${name}`, "CACHE", name);
    },
  };
}
