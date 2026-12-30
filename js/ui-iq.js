// Raw I/Q panel: record, list, download and play SigMF captures
import { formatDateTime, onLanguageChange, t } from "./i18n.js";
import { $ } from "./dom.js";
import { state } from "./state.js";
import { RecordingStore } from "./recording-store.js";
import { IqRecorder } from "./iq-recorder.js";
import { openCapture } from "./sigmf.js";
import { ReplayDevice } from "./replay.js";

const mb = (bytes) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

export function createIqPanel({ getRecordingInfo, connectReplay, disconnect, showError, hideError }) {
  const btnRecord = $("btnRecordIq");
  const btnOpen = $("btnOpenIq");
  const fileInput = $("iqFileInput");
  const loopToggle = $("iqLoopToggle");
  const status = $("iqStatus");
  const list = $("iqList");
  const store = new RecordingStore("iq");
  const recorder = new IqRecorder({ onFull: () => stop(t("A gravação parou no limite de 1 GB.")) });
  const shownCaptures = new Map(); // capture -> its URL, oldest first
  let player = null;
  let shown = "";

  function setStatus(text) {
    if (text === shown) return;
    shown = text;
    status.textContent = text;
  }

  function renderButton() {
    const on = recorder.recording;
    btnRecord.classList.toggle("recording", on);
    btnRecord.setAttribute("aria-pressed", on ? "true" : "false");
    btnRecord.textContent = on ? t("■ Parar gravação de I/Q") : t("● Gravar sinal bruto (I/Q)");
  }

  function showEmpty() {
    list.innerHTML = `<p class="empty-msg">${t("Nenhuma captura ainda.")}</p>`;
  }

  function addRow(rec) {
    list.querySelector(".empty-msg")?.remove();
    const url = URL.createObjectURL(rec.blob);
    shownCaptures.set(rec, url);
    const item = document.createElement("div");
    item.className = "rec-item";
    const meta = document.createElement("div");
    meta.className = "rec-meta";
    const title = document.createElement("span");
    title.textContent = `${(rec.freqHz / 1e6).toFixed(3)} MHz · ${(rec.sampleRate / 1e6).toFixed(3)} MSPS`;
    const size = document.createElement("span");
    size.textContent = `${rec.durationSec.toFixed(1)} s · ${mb(rec.sizeBytes)}`;
    meta.append(title, size);
    const date = document.createElement("p");
    date.className = "ism-note";
    date.textContent = formatDateTime(rec.startedAt);
    item.append(meta, date);
    if (rec.losses.length) {
      const warn = document.createElement("p");
      warn.className = "ism-note iq-loss";
      warn.textContent = t("{n} perda(s) de amostras durante a gravação.", { n: rec.losses.length });
      item.append(warn);
    }
    if (rec.lowLevel) {
      const warn = document.createElement("p");
      warn.className = "ism-note iq-loss";
      warn.textContent = t("Sinal fraco demais: aumente o ganho e grave de novo.");
      item.append(warn);
    }
    const actions = document.createElement("div");
    actions.className = "btn-row-tight";
    const play = document.createElement("button");
    play.type = "button";
    play.className = "btn btn-ghost btn-xs";
    play.textContent = t("▶ Reproduzir");
    play.addEventListener("click", () => open([new File([rec.blob], rec.filename)]));
    const dl = document.createElement("a");
    dl.className = "btn btn-ghost btn-xs";
    dl.href = url;
    dl.download = rec.filename;
    dl.textContent = t("⬇ Baixar .sigmf");
    dl.title = rec.filename;
    const del = document.createElement("button");
    del.type = "button";
    del.className = "btn btn-ghost btn-xs";
    del.textContent = "×";
    del.title = t("Excluir captura");
    del.setAttribute("aria-label", t("Excluir {name}", { name: rec.filename }));
    del.addEventListener("click", () => {
      URL.revokeObjectURL(url);
      shownCaptures.delete(rec);
      item.remove();
      store.remove(rec.id).catch(() => {});
      if (!list.children.length) showEmpty();
    });
    actions.append(play, dl, del);
    item.append(actions);
    list.prepend(item);
  }

  function start() {
    if (!state.device) return showError(t("Nada para gravar: conecte um rádio ou abra o Demo primeiro."));
    if (state.deviceType === "replay") return showError(t("Este sinal já vem de um arquivo I/Q."));
    const info = getRecordingInfo();
    if (!info) return showError(t("Pare o scanner antes de gravar I/Q: a gravação precisa de uma frequência fixa."));
    hideError();
    recorder.start(info);
    renderButton();
    tick();
  }

  /** Finish the recording, if there is one. reason: shown when the app, not the user, stopped it. */
  function stop(reason = "") {
    if (!recorder.recording) return;
    const rec = recorder.stop();
    renderButton();
    const say = (text) => setStatus([reason, text].filter(Boolean).join(" "));
    if (!rec) return say(t("Nenhuma amostra recebida."));
    rec.id = `${rec.startedAt}-iq`;
    addRow(rec);
    say(t("Guardando a captura…"));
    const saving = shown;
    store.put(rec).then(
      () => t("Captura guardada neste navegador."),
      () => t("Não foi possível guardar a captura: baixe antes de fechar a página.")
    ).then((text) => {
      if (shown === saving) say(text); // unless something newer is on display
    });
  }

  async function open(files) {
    if (!files.length) return;
    let capture;
    try {
      capture = await openCapture(files);
    } catch (err) {
      showError(t("Não foi possível abrir a captura: {error}", { error: err.message }));
      return;
    }
    const dev = new ReplayDevice(capture, {
      loop: loopToggle.checked,
      onEnd: async () => {
        if (state.device !== dev) return;
        await disconnect();
        player = null; // otherwise the next tick would erase the message
        setStatus(t("Reprodução concluída."));
      },
    });
    await connectReplay(dev);
    if (state.device !== dev) return;
    player = dev;
    tick();
  }

  /** Refresh the progress line. */
  function tick() {
    if (recorder.recording) {
      setStatus(`${t("Gravando: {sec} s", { sec: Math.floor(recorder.durationSec) })} · ${mb(recorder.bytes)}`);
    } else if (player && state.device === player) {
      const { name, durationSec, truncated, losses } = player.capture;
      setStatus(
        t("Reproduzindo {name}: {sec} de {total} s", { name, sec: Math.floor(player.positionSec), total: Math.ceil(durationSec) }) +
          (losses ? ` · ${t("{n} perda(s) na gravação original", { n: losses })}` : "") +
          (truncated ? ` · ${t("só o primeiro trecho, porque a frequência muda depois")}` : "")
      );
    } else if (player) {
      player = null;
      setStatus("");
    }
  }

  btnRecord.addEventListener("click", () => (recorder.recording ? stop() : start()));
  btnOpen.addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", async () => {
    const files = Array.from(fileInput.files);
    fileInput.value = ""; // allows choosing the same file again
    await open(files);
  });
  loopToggle.addEventListener("change", () => {
    if (player) player.loop = loopToggle.checked;
  });
  window.addEventListener("beforeunload", (e) => {
    if (recorder.recording) e.preventDefault();
  });

  store.all().then((saved) => {
    for (const rec of saved.sort((a, b) => a.startedAt - b.startedAt)) addRow(rec);
  }, () => {}); // no storage: captures of this visit stay in memory

  onLanguageChange(() => {
    renderButton();
    if (recorder.recording || player) tick();
    else setStatus("");
    const captures = [...shownCaptures];
    if (!captures.length) return showEmpty();
    list.replaceChildren();
    for (const [rec, url] of captures) {
      URL.revokeObjectURL(url);
      addRow(rec);
    }
  });

  return { recorder, stop, open, tick };
}
