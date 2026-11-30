// Estimador de marcha: a relação rpm ÷ velocidade é quase constante em cada marcha.
// Aprende sozinho (ajusta os valores pouco a pouco) e pode ser calibrado tocando na marcha real.
export const PRIOR = [112, 62, 40, 30, 24]; // rpm por km/h da 1ª à 5ª (valores típicos de um popular 1.0/1.4)
const MIN_SPEED = 8, MIN_RPM = 600, TOL = 0.11, CONFIRM = 3;

export class GearEstimator {
  constructor(centers) {
    this.centers = (centers && centers.length >= 2 ? centers : PRIOR).map(Number);
    this.reset(false);
  }
  reset(keepCenters = true) {
    if (!keepCenters) this._lastCenters = null;
    this.gear = null; this._cand = null; this._candN = 0; this._stable = 0;
    this._lastRpm = null; this._lastT = null; this._shiftUntil = 0; this.dirty = false;
  }
  _nearest(r) {
    let best = -1, bd = Infinity;
    this.centers.forEach((c, i) => { const d = Math.abs(Math.log(r / c)); if (d < bd) { bd = d; best = i; } });
    return [best, bd];
  }
  /** Entra com rpm e velocidade (km/h); devolve {gear, shifting, hint, ratio}. */
  update(rpm, speed, t = Date.now()) {
    const out = { gear: null, shifting: false, hint: "", ratio: null };
    const dt = this._lastT == null ? 0 : (t - this._lastT) / 1000;
    const dRpm = this._lastRpm != null && dt > 0.05 && dt < 3 ? (rpm - this._lastRpm) / dt : 0;
    this._lastRpm = rpm; this._lastT = t;
    if (!(speed >= MIN_SPEED && rpm >= MIN_RPM)) {
      this.gear = null; this._cand = null; this._candN = 0; this._stable = 0;
      return out; // parado, em ponto morto ou motor desligado
    }
    const r = rpm / speed; out.ratio = r;
    const [idx, dist] = this._nearest(r);
    if (dRpm < -800) this._shiftUntil = t + 1200; // rotação despencando = pé no fundo da embreagem / troca
    if (dist > TOL) { // entre marchas (embreagem apertada ou patinando)
      this._shiftUntil = t + 1500; this._cand = null; this._candN = 0; this._stable = 0;
    } else {
      if (this._cand === idx) this._candN++; else { this._cand = idx; this._candN = 1; }
      if (this._candN >= CONFIRM && this.gear !== idx + 1) {
        if (this.gear != null) this._shiftUntil = t + 1200;
        this.gear = idx + 1;
      }
      if (dist < 0.04 && this.gear === idx + 1 && t >= this._shiftUntil) { // aprende o valor real
        if (++this._stable >= 4) { this.centers[idx] = Math.exp(0.95 * Math.log(this.centers[idx]) + 0.05 * Math.log(r)); this.dirty = true; }
      } else this._stable = 0;
    }
    out.gear = this.gear;
    out.shifting = t < this._shiftUntil;
    if (!out.shifting && this.gear) {
      if (rpm >= 4200 && this.gear < this.centers.length) out.hint = "up";
      else if (rpm <= 1300 && this.gear > 1 && speed >= 15) out.hint = "down";
    }
    return out;
  }
  /** Calibra: o motorista diz qual é a marcha atual. */
  setGear(n, rpm, speed) {
    if (!(speed >= MIN_SPEED && rpm >= MIN_RPM) || n < 1 || n > 8) return false;
    const r = rpm / speed;
    while (this.centers.length < n) this.centers.push(this.centers[this.centers.length - 1] * 0.82);
    this.centers[n - 1] = r; this.gear = n; this._cand = n - 1; this._candN = CONFIRM; this.dirty = true;
    return true;
  }
}

export function rpmColor(r) {
  if (r < 1200) return "#4aa3ff";
  if (r < 2500) return "#34d3a0";
  if (r < 3500) return "#b6e04a";
  if (r < 4500) return "#ffd23f";
  if (r < 5500) return "#ff9a2e";
  return "#ff4d4d";
}
