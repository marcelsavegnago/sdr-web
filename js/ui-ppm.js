// Frequency correction (ppm): manual value and measurement against an FM station
import { formatNumber, onLanguageChange, t } from "./i18n.js";
import { $ } from "./dom.js";
import { state } from "./state.js";
import { CarrierMeter, PPM_LIMIT, clampPpm, isFmReference, ppmFromOffset } from "./ppm.js";

const isRadio = (type) => type === "hackrf" || type === "rtlsdr";

export function createPpmPanel({ getTunedFreqHz, showError, save }) {
  const group = $("ppmGroup");
  const input = $("ppmInput");
  const btnMeasure = $("btnMeasurePpm");
  const status = $("ppmStatus");
  const values = { hackrf: 0, rtlsdr: 0 }; // each radio has its own crystal
  let meter = null;
  let tuneSeq = 0;

  const get = (type) => values[type] ?? 0;

  async function apply(type, ppm) {
    values[type] = clampPpm(ppm);
    input.value = String(values[type]);
    save();
    if (state.device && state.deviceType === type) {
      try {
        await state.device.setPpm(values[type]);
      } catch (err) {
        showError(t("Erro ao corrigir a frequência: {error}", { error: err.message }));
      }
    }
  }

  function finish(text) {
    meter = null;
    btnMeasure.textContent = t("Medir com uma FM");
    status.textContent = text;
  }

  function sync() {
    const type = state.deviceType;
    group.classList.toggle("hidden", !isRadio(type));
    if (isRadio(type)) input.value = String(get(type));
    if (meter) finish(t("Medição cancelada."));
    else status.textContent = "";
  }

  function onMetrics(metrics, blockSec) {
    if (!meter) return;
    if (state.tuneSeq !== tuneSeq) return finish(t("Medição cancelada: a sintonia mudou."));
    if (!Number.isFinite(metrics.carrierOffsetHz)) return;
    const res = meter.add(metrics.carrierOffsetHz, metrics.snrDb, blockSec);
    if (!res) {
      status.textContent = t("Medindo… {sec} de {total} s", { sec: Math.floor(meter.sec), total: meter.seconds });
      return;
    }
    if (res.weak) return finish(t("Sinal fraco demais para medir. Escolha uma emissora mais forte."));
    const type = state.deviceType;
    const ppm = ppmFromOffset(res.offsetHz, getTunedFreqHz(), get(type));
    if (Math.abs(ppm) > PPM_LIMIT) return finish(t("Desvio alto demais: confira se a frequência é a da emissora."));
    finish(
      t("Desvio medido: {hz} Hz. Correção ajustada para {ppm} ppm. Repita em outra emissora para confirmar.", {
        hz: Math.round(res.offsetHz),
        ppm: formatNumber(clampPpm(ppm)),
      })
    );
    apply(type, ppm);
  }

  input.addEventListener("change", () => {
    if (meter) finish(t("Medição cancelada."));
    if (isRadio(state.deviceType)) apply(state.deviceType, input.value);
  });

  btnMeasure.addEventListener("click", () => {
    if (meter) return finish(t("Medição cancelada."));
    if (!isFmReference(getTunedFreqHz(), state.mode)) {
      status.textContent = t("Sintonize em WFM a frequência exata de uma emissora FM forte, como 99,500 MHz.");
      return;
    }
    meter = new CarrierMeter();
    tuneSeq = state.tuneSeq;
    btnMeasure.textContent = t("Cancelar medição");
    status.textContent = t("Medindo…");
  });

  onLanguageChange(() => {
    if (meter) btnMeasure.textContent = t("Cancelar medição");
    else finish(""); // the old result was in the previous language
  });

  return {
    get,
    sync,
    onMetrics,
    load: (s) => {
      if (s.ppmHackrf !== undefined) values.hackrf = s.ppmHackrf;
      if (s.ppmRtlsdr !== undefined) values.rtlsdr = s.ppmRtlsdr;
    },
  };
}
