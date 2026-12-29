// Recordings list: playback, download and removal
import { $ } from "./dom.js";
import { RecordingStore } from "./recording-store.js";
import { RecordingLibrary } from "./recordings.js";

const when = (date) => date.toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "medium" });

export function createRecordingsPanel() {
  const list = $("recordingsList");
  const count = $("recCount");
  const summary = $("recSummary");
  const btnClear = $("btnClearRecordings");
  const rows = new Map(); // id -> element; kept across updates so playback is not interrupted
  const library = new RecordingLibrary({ store: new RecordingStore("wav"), onChange: render });

  function createRow(rec) {
    const item = document.createElement("div");
    item.className = "rec-item";

    const meta = document.createElement("div");
    meta.className = "rec-meta";
    const title = document.createElement("span");
    title.textContent = `${(rec.freqHz / 1e6).toFixed(3)} MHz · ${rec.mode}`;
    const duration = document.createElement("span");
    duration.textContent = `${rec.durationSec.toFixed(1)} s`;
    meta.append(title, duration);
    const date = document.createElement("p");
    date.className = "ism-note";
    date.textContent = when(rec.timestamp);

    const audio = document.createElement("audio");
    audio.controls = true;
    audio.preload = "none"; // there may be hundreds of clips
    audio.src = rec.url;

    const actions = document.createElement("div");
    actions.className = "btn-row-tight";
    const dl = document.createElement("a");
    dl.className = "btn btn-ghost btn-xs";
    dl.href = rec.url;
    dl.download = rec.filename;
    dl.textContent = "⬇ Baixar .wav";
    dl.title = rec.filename;
    const del = document.createElement("button");
    del.type = "button";
    del.className = "btn btn-ghost btn-xs";
    del.textContent = "×";
    del.title = "Excluir gravação";
    del.setAttribute("aria-label", `Excluir ${rec.filename}`);
    del.addEventListener("click", () => library.remove(rec.id));
    actions.append(dl, del);

    item.append(meta, date, audio, actions);
    return item;
  }

  function render() {
    const items = library.items;
    count.textContent = String(items.length);
    btnClear.classList.toggle("hidden", items.length === 0);

    const ids = new Set(items.map((r) => r.id));
    for (const [id, el] of rows) {
      if (ids.has(id)) continue;
      el.remove();
      rows.delete(id);
    }
    list.querySelector(".empty-msg")?.remove();
    if (items.length === 0) {
      list.innerHTML = '<p class="empty-msg">Nenhuma gravação ainda. Clique em ● REC ou pressione R.</p>';
    }
    // Newest first: only new rows are inserted, each one before the next older recording
    let next = null;
    for (let i = items.length - 1; i >= 0; i--) {
      let el = rows.get(items[i].id);
      if (!el) {
        el = createRow(items[i]);
        rows.set(items[i].id, el);
        list.insertBefore(el, next);
      }
      next = el;
    }

    const mb = library.totalBytes / (1024 * 1024);
    summary.textContent = items.length
      ? (library.unsaved
          ? `${mb.toFixed(1)} MB. ${library.unsaved} gravação(ões) ainda só na memória: baixe antes de fechar a página.`
          : `${mb.toFixed(1)} MB guardados neste navegador. Limpar os dados do site apaga tudo.`) +
        (library.discarded
          ? ` ${library.discarded} gravação(ões) automática(s) antiga(s) removida(s) pelo limite de 1 GB.`
          : "")
      : "";
  }

  btnClear.addEventListener("click", () => {
    if (window.confirm(`Excluir as ${library.items.length} gravações guardadas? Não dá para desfazer.`)) library.clear();
  });
  window.addEventListener("beforeunload", (e) => {
    if (library.unsaved) e.preventDefault();
  });
  library.load();
  return { library };
}
