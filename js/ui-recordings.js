// Recordings list: playback, download and removal
import { formatDateTime, onLanguageChange, t } from "./i18n.js";
import { $ } from "./dom.js";
import { RecordingStore } from "./recording-store.js";
import { RecordingLibrary } from "./recordings.js";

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
    date.textContent = formatDateTime(rec.timestamp);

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
    dl.textContent = t("⬇ Baixar .wav");
    dl.title = rec.filename;
    const del = document.createElement("button");
    del.type = "button";
    del.className = "btn btn-ghost btn-xs";
    del.textContent = "×";
    del.title = t("Excluir gravação");
    del.setAttribute("aria-label", t("Excluir {name}", { name: rec.filename }));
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
      list.innerHTML = `<p class="empty-msg">${t("Nenhuma gravação ainda. Clique em ● REC ou pressione R.")}</p>`;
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
          ? t("{mb} MB. {n} gravação(ões) ainda só na memória: baixe antes de fechar a página.", { mb: mb.toFixed(1), n: library.unsaved })
          : t("{mb} MB guardados neste navegador. Limpar os dados do site apaga tudo.", { mb: mb.toFixed(1) })) +
        (library.discarded
          ? ` ${t("{n} gravação(ões) automática(s) antiga(s) removida(s) pelo limite de 1 GB.", { n: library.discarded })}`
          : "")
      : "";
  }

  btnClear.addEventListener("click", () => {
    if (window.confirm(t("Excluir as {n} gravações guardadas? Não dá para desfazer.", { n: library.items.length }))) library.clear();
  });
  window.addEventListener("beforeunload", (e) => {
    if (library.unsaved) e.preventDefault();
  });
  onLanguageChange(() => {
    for (const el of rows.values()) el.remove();
    rows.clear();
    render();
  });
  library.load();
  return { library };
}
