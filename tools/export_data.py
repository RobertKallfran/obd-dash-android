"""Gera engine/data.js a partir dos dados em Python do projeto de PC (sinais, explicações, códigos DTC).

Uso (na pasta do projeto de PC):  python export_data.py /caminho/obd-palio /caminho/obd-android/engine/data.js
"""
import json
import sys
from pathlib import Path

root = Path(sys.argv[1])
sys.path.insert(0, str(root))
from backend import dtc_pt  # noqa: E402
from backend.signal_info import SIGNAL_INFO  # noqa: E402
from backend.sources import SIGNALS, GRUPOS  # noqa: E402
from backend.pids import PIDS  # noqa: E402
from backend import consumption, profiles, vehicle  # noqa: E402

common = {k: {"nome": v[0], "explicacao": v[1], "causas": v[2]} for k, v in dtc_pt._COMMON.items()}
out = ("// GERADO por tools/export_data.py: não edite à mão.\n"
       f"export const SIGNALS = {json.dumps(SIGNALS, ensure_ascii=False, indent=1)};\n"
       f"export const SIGNAL_INFO = {json.dumps(SIGNAL_INFO, ensure_ascii=False, indent=1)};\n"
       f"export const GRUPOS = {json.dumps(GRUPOS, ensure_ascii=False)};\n"
       f"export const PIDS = {json.dumps({k: [v[0], v[1]] for k, v in PIDS.items()})};\n"
       f"export const DTC_COMMON = {json.dumps(common, ensure_ascii=False, indent=1)};\n"
       f"export const DTC_CATEGORY = {json.dumps(dtc_pt._CATEGORY, ensure_ascii=False)};\n")
out += (f"export const WMI = {json.dumps(vehicle.WMI, ensure_ascii=False)};\n"
        f"export const CORES = {json.dumps(vehicle.CORES, ensure_ascii=False)};\n"
        f"export const ANO_CHARS = {json.dumps(vehicle._ANO)};\n"
        f"export const PROFILES = {json.dumps(profiles.PROFILES, ensure_ascii=False, indent=1)};\n"
        f"export const POR_MARCA = {json.dumps(profiles.POR_MARCA, ensure_ascii=False)};\n"
        f"export const DEFAULT_CFG = {json.dumps(consumption.DEFAULT_CFG, ensure_ascii=False, indent=1)};\n"
        f"export const ETANOL = {json.dumps(consumption.ETANOL)};\n")
Path(sys.argv[2]).write_text(out, encoding="utf-8")
print("ok", len(common), "códigos")
