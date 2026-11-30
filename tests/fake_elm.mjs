/** Plugin "BluetoothSerial" falso: finge um ELM327 v1.5 ligado a um carro CAN. */
export function makeFakePlugin({ ecu = true, silent = false, failConnect = false, pids = {} } = {}) {
  let onRead = null;
  const table = { "0100": "41 00 98 18 80 01", "0120": "41 20 80 00 00 01", "0140": "41 40 44 00 00 00",
    "010C": "41 0C 1A F8", "010D": "41 0D 3C", "0105": "41 05 5A", "0104": "41 04 80", "010B": "41 0B 28", "0111": "41 11 40",
    "0101": "41 01 82 07 E5 05", "03": "43 02 01 71 04 20", "04": "44", ...pids };
  const log = [];
  const answer = (c) => {
    if (c === "ATZ" || c === "ATI") return "ELM327 v1.5";
    if (c === "ATDP") return "ISO 15765-4 (CAN 11/500)";
    if (c.startsWith("AT")) return "OK";
    if (!ecu) return "UNABLE TO CONNECT";
    return table[c] ?? "NO DATA";
  };
  return {
    log,
    async connect() { if (failConnect) throw new Error("connect falhou"); },
    async connectInsecure() { if (failConnect) throw new Error("connectInsecure falhou"); },
    async addListener(ev, cb) { onRead = cb; return { remove: async () => { onRead = null; } }; },
    async startNotifications() {},
    async stopNotifications() {},
    async disconnect() {},
    async write({ value }) {
      const cmd = value.replace(/\s+/g, "").toUpperCase().replace(/\r/g, "");
      log.push(cmd);
      if (silent) return;
      setTimeout(() => onRead && onRead({ value: answer(cmd) + "\r\r>" }), 2);
    },
    async scan() { return { devices: [{ name: "OBDII", address: "AA:BB:CC:DD:EE:FF" }] }; },
  };
}
