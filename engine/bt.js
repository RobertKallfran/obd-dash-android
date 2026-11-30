/** Transporte Bluetooth clássico (SPP) para o ELM327, usando o plugin nativo "BluetoothSerial" do Capacitor. */
import { ElmError } from "./elm.js";

export function plugin() {
  const cap = globalThis.Capacitor;
  if (!cap || !cap.registerPlugin) throw new ElmError("Bluetooth indisponível: abra este programa pelo aplicativo Android.");
  return (plugin.cache ||= cap.registerPlugin("BluetoothSerial"));
}

export const resetPlugin = () => { plugin.cache = null; };

export async function scanDevices() {
  const r = await plugin().scan();
  return (r.devices || []).map((d) => ({ device: d.address || d.id, desc: d.name || "sem nome" }));
}

export class BtTransport {
  constructor(address, P = plugin()) {
    this.P = P; this.address = address; this.connected = false;
    this.waiter = null; this.buf = ""; this.chain = Promise.resolve(); this.listener = null;
  }

  async open() {
    try { await this.P.connect({ address: this.address }); }
    catch (e1) {
      try { await this.P.connectInsecure({ address: this.address }); }
      catch (e2) {
        throw new ElmError("Não consegui conectar ao adaptador Bluetooth. Pareie-o antes nas configurações do Android (senha 1234 ou 0000), " +
                           "confirme que ele está ligado na porta OBD2 e tente de novo. Detalhe: " + (e2?.message || e1?.message || e2));
      }
    }
    this.connected = true;
    this.listener = await this.P.addListener("onRead", (r) => this._onRead(r.value));
    await this.P.startNotifications({ address: this.address, delimiter: ">" });
  }

  _onRead(v) {
    this.buf += v ?? "";
    if (this.waiter) { const w = this.waiter; this.waiter = null; w(this.buf); }
  }

  /** Envia um comando e espera a resposta até o prompt. Um de cada vez. */
  request(cmd, timeoutMs = 3000) {
    const run = async () => {
      if (!this.connected) throw new ElmError("Conexão com o adaptador perdida.");
      this.buf = "";
      const got = new Promise((resolve) => {
        const timer = setTimeout(() => { this.waiter = null; resolve(this.buf); }, timeoutMs);
        this.waiter = (x) => { clearTimeout(timer); resolve(x); };
      });
      try { await this.P.write({ address: this.address, value: cmd + "\r" }); }
      catch (e) { this.connected = false; throw new ElmError("Conexão com o adaptador perdida: " + (e?.message || e)); }
      return got;
    };
    const p = this.chain.then(run, run);
    this.chain = p.catch(() => {});
    return p;
  }

  async close() {
    this.connected = false;
    try { await this.listener?.remove(); } catch { /* ok */ }
    try { await this.P.stopNotifications({ address: this.address }); } catch { /* ok */ }
    try { await this.P.disconnect({ address: this.address }); } catch { /* ok */ }
  }
}
