// Listening filters: noise reduction, whistle notch and impulse blanker
import { formatNumber, t } from "./i18n.js";
import { $ } from "./dom.js";
import { state } from "./state.js";

export const NOISE_SETTINGS = ["noiseReduction", "notchMode", "notchHz", "blanker"];

export function createNoisePanel({ onChange }) {
  const controls = {
    noiseReduction: $("nrSelect"),
    notchMode: $("notchSelect"),
    notchHz: $("notchSlider"),
    blanker: $("blankerSelect"),
  };
  const status = $("notchStatus");

  /** Show what is in the state. */
  function sync() {
    for (const [key, el] of Object.entries(controls)) el.value = String(state[key]);
    $("notchManualWrap").classList.toggle("hidden", state.notchMode !== "manual");
    $("notchValue").textContent = `${state.notchHz} Hz`;
  }

  for (const [key, el] of Object.entries(controls)) {
    el.addEventListener("input", () => {
      state[key] = key === "notchHz" ? Number(el.value) : el.value;
      sync();
      onChange();
    });
  }

  /** Tells which whistles the automatic filter is removing. */
  function onMetrics({ notchesHz = [] }) {
    const text =
      state.notchMode === "auto" && notchesHz.length
        ? t("Removendo {list} Hz", { list: notchesHz.map((hz) => formatNumber(hz)).join(" + ") })
        : "";
    if (status.textContent !== text) status.textContent = text;
  }

  return { sync, onMetrics };
}
