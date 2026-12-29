// Raw I/Q panel: record, list, download and play SigMF captures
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
  const recorder = new IqRecorder({ onFull: () => stop("A gravação parou no limite de 1 GB.") });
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
    btnRecord.textContent = on ? "■ Parar gravação de I/Q" : "● Gravar sinal bruto (I/Q)";
  }

  function addRow(rec) {
    list.querySelector(".empty-msg")?.remove();
    const url = URL.createObjectURL(rec.blob);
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
    date.textContent = new Date(rec.startedAt).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "medium" });
    item.append(meta, date);
    if (rec.losses.length) {
      const warn = document.createElement("p");
      warn.className = "ism-note iq-loss";
      warn.textContent = `${rec.losses.length} perda(s) de amostras durante a gravação.`;
      item.append(warn);
    }
    if (rec.lowLevel) {
      const warn = document.createElement("p");
      warn.className = "ism-note iq-loss";
      warn.textContent = "Sinal fraco demais: aumente o ganho e grave de novo.";
      item.append(warn);
    }
    const actions = document.createElement("div");
    actions.className = "btn-row-tight";
    const play = document.createElement("button");
    play.type = "button";
    play.className = "btn btn-ghost btn-xs";
    play.textContent = "▶ Reproduzir";
    play.addEventListener("click", () => open([new File([rec.blob], rec.filename)]));
    const dl = document.createElement("a");
    dl.className = "btn btn-ghost btn-xs";
    dl.href = url;
    dl.download = rec.filename;
    dl.textContent = "⬇ Baixar .sigmf";
    dl.title = rec.filename;
    const del = document.createElement("button");
    del.type = "button";
    del.className = "btn btn-ghost btn-xs";
    del.textContent = "×";
    del.title = "Excluir captura";
    del.setAttribute("aria-label", `Excluir ${rec.filename}`);
    del.addEventListener("click", () => {
      URL.revokeObjectURL(url);
      item.remove();
      store.remove(rec.id).catch(() => {});
      if (!list.children.length) list.innerHTML = '<p class="empty-msg">Nenhuma captura ainda.</p>';
    });
    actions.append(play, dl, del);
    item.append(actions);
    list.prepend(item);
  }

  function start() {
    if (!state.device) return showError("Nada para gravar: conecte um rádio ou abra o Demo primeiro.");
    if (state.deviceType === "replay") return showError("Este sinal já vem de um arquivo I/Q.");
    const info = getRecordingInfo();
    if (!info) return showError("Pare o scanner antes de gravar I/Q: a gravação precisa de uma frequência fixa.");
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
    if (!rec) return say("Nenhuma amostra recebida.");
    rec.id = `${rec.startedAt}-iq`;
    addRow(rec);
    say("Guardando a captura…");
    const saving = shown;
    store.put(rec).then(
      () => "Captura guardada neste navegador.",
      () => "Não foi possível guardar a captura: baixe antes de fechar a página."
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
      showError(`Não foi possível abrir a captura: ${err.message}`);
      return;
    }
    const dev = new ReplayDevice(capture, {
      loop: loopToggle.checked,
      onEnd: async () => {
        if (state.device !== dev) return;
        await disconnect();
        player = null; // otherwise the next tick would erase the message
        setStatus("Reprodução concluída.");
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
      setStatus(`Gravando: ${Math.floor(recorder.durationSec)} s · ${mb(recorder.bytes)}`);
    } else if (player && state.device === player) {
      const { name, durationSec, truncated, losses } = player.capture;
      setStatus(
        `Reproduzindo ${name}: ${Math.floor(player.positionSec)} de ${Math.ceil(durationSec)} s` +
          (losses ? ` · ${losses} perda(s) na gravação original` : "") +
          (truncated ? " · só o primeiro trecho, porque a frequência muda depois" : "")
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

  return { recorder, stop, open, tick };
}
