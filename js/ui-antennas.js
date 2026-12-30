// Antenna comparison: guides the measurements in turns and says how far to trust the result
import { formatNumber, onLanguageChange, t } from "./i18n.js";
import { AntennaTest } from "./antenna-compare.js";
import { $ } from "./dom.js";
import { state } from "./state.js";

const NAMES_KEY = "sdr-web-antennas-v1";
const TICK_MS = 500;
const MIN_RECEIVED = 0.8; // of the measurement time, or the numbers would not be comparable

const oneDigit = (n) => formatNumber(n, 1, 1);

/**
 * isReady(): a live source is tuned to ADS-B. radioKey(): changes with the gain and the radio.
 * receivedSeconds(): signal processed since the radio was connected.
 */
export function createAntennasPanel({ isReady, radioKey, receivedSeconds, onResult }) {
  const inputs = [$("antennaNameA"), $("antennaNameB")];
  const buttons = [$("btnMeasureA"), $("btnMeasureB")];
  const duration = $("antennaDuration");
  const status = $("antennaStatus");
  const progress = $("antennaProgress");
  const table = $("antennaTable");
  const verdict = $("antennaVerdict");
  const test = new AntennaTest();
  let timer = null;
  let run = null; // { device, startedAt, startSeconds, seconds }
  let problem = null; // () => text, so that it follows the language

  try {
    const saved = JSON.parse(globalThis.localStorage.getItem(NAMES_KEY));
    inputs.forEach((input, i) => (input.value = String(saved?.[i] ?? "").slice(0, input.maxLength)));
  } catch {
    // Missing, blocked or corrupted storage
  }

  const name = (i) => inputs[i].value.trim() || (i ? t("Antena B") : t("Antena A"));

  function verdictText(r) {
    if (r.verdict === "incomplete") return "";
    if (r.verdict === "few") return t("Poucos aviões para comparar. Meça de novo por mais tempo ou em um horário com mais voos.");
    if (r.verdict === "similar") return t("Sem diferença prática: as duas receberam quase o mesmo.");
    if (r.verdict === "unclear") {
      return t("Inconclusivo: a diferença pode vir só dos aviões que passaram. Continue alternando as antenas.");
    }
    const best = name(r.better);
    const other = name(1 - r.better);
    if (r.ratio === null) return t("Indício: só {best} recebeu aviões. Para confirmar, continue alternando as antenas.", { best });
    const range = [r.ratio, r.low, r.high].map((x) => (r.better ? 1 / x : x));
    const [low, high] = [Math.min(range[1], range[2]), Math.max(range[1], range[2])];
    const params = { best, other, x: oneDigit(range[0]), low: oneDigit(low), high: oneDigit(high) };
    return r.verdict === "reliable"
      ? t("Resultado confiável: {best} recebeu {x} vezes as mensagens de {other} (provável entre {low} e {high}).", params)
      : t("Indício: {best} recebeu {x} vezes as mensagens de {other} (provável entre {low} e {high}). Para confirmar, continue alternando as antenas.", params);
  }

  function statusText() {
    if (run) return t("Medindo {name}: faltam {s} s. Não mexa na antena nem no ganho.", { name: name(test.current.antenna), s: Math.max(0, Math.ceil(run.seconds - (performance.now() - run.startedAt) / 1000)) });
    if (problem) return problem();
    if (!test.measurements.length) return t("Conecte a primeira antena, clique em ✈ Radar ADS-B e depois em Medir.");
    if (["reliable", "similar"].includes(test.result().verdict)) return t("Comparação concluída. Medir mais vezes deixa o resultado mais preciso.");
    return t("Agora troque para {name} e clique em Medir.", { name: name(test.next) });
  }

  function row(label, values) {
    const tr = document.createElement("tr");
    const th = document.createElement("th");
    th.scope = "row";
    th.textContent = label;
    tr.append(th, ...values.map((value) => Object.assign(document.createElement("td"), { textContent: value })));
    return tr;
  }

  function render() {
    status.textContent = statusText();
    progress.classList.toggle("hidden", !run);
    if (run) progress.value = Math.min(1, (performance.now() - run.startedAt) / 1000 / run.seconds);
    $("btnAntennaCancel").classList.toggle("hidden", !run);
    $("btnAntennaRestart").classList.toggle("hidden", Boolean(run) || !test.measurements.length);
    duration.disabled = Boolean(run);
    buttons.forEach((button, i) => {
      button.textContent = t("Medir {name}", { name: name(i) });
      button.disabled = Boolean(run);
      const next = !run && i === test.next;
      button.classList.toggle("btn-primary", next);
      button.classList.toggle("btn-ghost", !next);
    });
    $("antennaPowerNote").classList.toggle("hidden", !state.device?.antennaPower);

    const r = test.result();
    table.classList.toggle("hidden", !test.measurements.length);
    verdict.classList.toggle("hidden", !verdictText(r));
    verdict.dataset.verdict = r.verdict;
    verdict.textContent = verdictText(r);
    if (!test.measurements.length) return;
    const head = document.createElement("tr");
    head.append(
      document.createElement("td"),
      ...[0, 1].map((i) => Object.assign(document.createElement("th"), { scope: "col", textContent: name(i) }))
    );
    const cells = (fn) => r.antennas.map((a) => (a.times ? fn(a) : "—"));
    table.replaceChildren(
      head,
      row(t("Mensagens por minuto"), cells((a) => formatNumber(Math.round(a.perMinute)))),
      row(t("Aviões"), cells((a) => formatNumber(a.aircraft))),
      row(t("Mais longe"), cells((a) => (a.farthestKm === null ? "—" : `${formatNumber(Math.round(a.farthestKm))} km`))),
      row(t("Medidas"), cells((a) => `${a.times} (${Math.round(a.seconds)} s)`))
    );
  }

  function stop() {
    clearInterval(timer);
    run = null;
  }

  function abort(reason) {
    stop();
    test.cancel();
    problem = reason;
    render();
  }

  function tick() {
    if (state.device !== run.device || !isReady()) {
      abort(() => t("Medida cancelada: a recepção de 1090 MHz parou."));
      return;
    }
    if (radioKey() !== test.radio) {
      abort(() => t("Medida cancelada: o ganho mudou. Volte ao ganho anterior ou recomece."));
      return;
    }
    if (performance.now() - run.startedAt >= run.seconds * 1000) {
      const seconds = receivedSeconds() - run.startSeconds;
      if (seconds < run.seconds * MIN_RECEIVED) {
        abort(() => t("Medida descartada: houve perdas demais na recepção."));
        return;
      }
      test.finish(seconds);
      stop();
      if (test.measurements.length >= 3) {
        const r = test.result();
        const numbers = r.antennas.map((a, i) => `${name(i)}: ${Math.round(a.perMinute)} msg/min`).join(", ");
        onResult(`${numbers}. ${verdictText(r)}`);
      }
    }
    render();
  }

  function measure(antenna) {
    if (!isReady()) {
      problem = () => t("Clique em ✈ Radar ADS-B e conecte o rádio antes de medir.");
      render();
      return;
    }
    if (test.radio !== null && radioKey() !== test.radio) {
      problem = () => t("O ganho ou o rádio mudou desde a primeira medida. Volte ao ajuste anterior ou recomece.");
      render();
      return;
    }
    problem = null;
    test.start(antenna, radioKey());
    run = { device: state.device, startedAt: performance.now(), startSeconds: receivedSeconds(), seconds: Number(duration.value) };
    timer = setInterval(tick, TICK_MS);
    render();
  }

  buttons.forEach((button, i) => button.addEventListener("click", () => measure(i)));
  $("btnAntennaCancel").addEventListener("click", () => abort(null));
  $("btnAntennaRestart").addEventListener("click", () => {
    test.clear();
    problem = null;
    render();
  });
  for (const input of inputs) {
    input.addEventListener("input", () => {
      try {
        globalThis.localStorage.setItem(NAMES_KEY, JSON.stringify(inputs.map((el) => el.value)));
      } catch {
        // Storage blocked: the names last until the page is closed
      }
      render();
    });
  }
  onLanguageChange(render);
  render();

  return {
    add(icao, distanceKm) {
      test.addMessage(icao);
      if (distanceKm !== null) test.addDistance(distanceKm);
    },
  };
}
