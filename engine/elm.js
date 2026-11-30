/** Conversa com o ELM327 por um "transporte" que só precisa de:  request(cmd, timeoutMs) -> texto até o prompt ">". */
import { adapterError, noData } from "./obd.js";

export class ElmError extends Error {}

export function toLines(raw, cmd = "") {
  return String(raw).split(/[\r\n]+/).map((l) => l.replace(/>/g, "").trim()).filter((l) => l && l !== cmd);
}

export class ElmLink {
  constructor(transport) { this.t = transport; this.protocolName = "-"; }

  async send(cmd, timeoutMs = 3000) {
    return toLines(await this.t.request(cmd, timeoutMs), cmd);
  }

  /** Reinicia o adaptador e configura: sem eco, sem quebra extra, sem espaços, sem cabeçalho, protocolo. */
  async init(protocol = null) {
    const z = await this.send("ATZ", 5000);
    if (!z.join(" ").toUpperCase().includes("ELM")) {
      // alguns clones demoram: tenta mais uma vez antes de desistir
      const z2 = await this.send("ATZ", 5000);
      if (!z2.join(" ").toUpperCase().includes("ELM") && !z2.length) {
        throw new ElmError("O adaptador não respondeu. Confira se ele está ligado na porta OBD2, com a ignição ligada, e pareado.");
      }
    }
    for (const c of ["ATE0", "ATL0", "ATS0", "ATH0", "ATAT1"]) await this.send(c, 2000);
    await this.send("ATST 64", 2000);
    await this.send(`ATSP${protocol ? String(protocol).replace(/\D/g, "") || "0" : "0"}`, 3000);
  }

  async describeProtocol() {
    const dp = await this.send("ATDP", 2000);
    this.protocolName = dp.join(" ").replace(/^AUTO,\s*/i, "") || "-";
    return this.protocolName;
  }
}

export { adapterError, noData };
