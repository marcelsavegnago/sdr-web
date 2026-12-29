// Recordings list: playback, download and removal
import { $ } from "./dom.js";
import { RecordingLibrary } from "./recordings.js";

export function createRecordingsPanel() {
  const list = $("recordingsList");
  const count = $("recCount");
  const summary = $("recSummary");
  const btnClear = $("btnClearRecordings");
  const rows = new Map(); // id -> element; kept across updates so playback is not interrupted
  const library = new RecordingLibrary({ onChange: render });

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

    const audio = document.createElement("audio");
    audio.controls = true;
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

    item.append(meta, audio, actions);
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
    // Newest first: only new rows are inserted
    for (let i = items.length - 1; i >= 0; i--) {
      if (rows.has(items[i].id)) continue;
      const el = createRow(items[i]);
      rows.set(items[i].id, el);
      list.prepend(el);
    }

    const mb = library.totalBytes / (1024 * 1024);
    summary.textContent = items.length
      ? `${mb.toFixed(1)} MB na memória. Baixe o que quiser guardar: tudo é apagado ao fechar a página.` +
        (library.discarded
          ? ` ${library.discarded} gravação(ões) automática(s) antiga(s) removida(s) pelo limite de 200 MB.`
          : "")
      : "";
  }

  btnClear.addEventListener("click", () => library.clear());
  return { library };
}
