// Frequency correction (ppm): manual value and measurement against an FM station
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
        showError(`Erro ao corrigir a frequência: ${err.message}`);
      }
    }
  }

  function finish(text) {
    meter = null;
    btnMeasure.textContent = "Medir com uma FM";
    status.textContent = text;
  }

  function sync() {
    const type = state.deviceType;
    group.classList.toggle("hidden", !isRadio(type));
    if (isRadio(type)) input.value = String(get(type));
    if (meter) finish("Medição cancelada.");
    else status.textContent = "";
  }

  function onMetrics(metrics, blockSec) {
    if (!meter) return;
    if (state.tuneSeq !== tuneSeq) return finish("Medição cancelada: a sintonia mudou.");
    if (!Number.isFinite(metrics.carrierOffsetHz)) return;
    const res = meter.add(metrics.carrierOffsetHz, metrics.snrDb, blockSec);
    if (!res) {
      status.textContent = `Medindo… ${Math.floor(meter.sec)} de ${meter.seconds} s`;
      return;
    }
    if (res.weak) return finish("Sinal fraco demais para medir. Escolha uma emissora mais forte.");
    const type = state.deviceType;
    const ppm = ppmFromOffset(res.offsetHz, getTunedFreqHz(), get(type));
    if (Math.abs(ppm) > PPM_LIMIT) return finish("Desvio alto demais: confira se a frequência é a da emissora.");
    finish(
      `Desvio medido: ${Math.round(res.offsetHz)} Hz. Correção ajustada para ${clampPpm(ppm).toLocaleString("pt-BR")} ppm. ` +
        "Repita em outra emissora para confirmar."
    );
    apply(type, ppm);
  }

  input.addEventListener("change", () => {
    if (meter) finish("Medição cancelada.");
    if (isRadio(state.deviceType)) apply(state.deviceType, input.value);
  });

  btnMeasure.addEventListener("click", () => {
    if (meter) return finish("Medição cancelada.");
    if (!isFmReference(getTunedFreqHz(), state.mode)) {
      status.textContent = "Sintonize em WFM a frequência exata de uma emissora FM forte, como 99,500 MHz.";
      return;
    }
    meter = new CarrierMeter();
    tuneSeq = state.tuneSeq;
    btnMeasure.textContent = "Cancelar medição";
    status.textContent = "Medindo…";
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
