// Received images kept in this browser, with a thumbnail, a download link and a delete button
import { formatDateTime, onLanguageChange, t } from "./i18n.js";
import { RecordingStore } from "./recording-store.js";

/** describe: text for an image, given its time. prefix: of the file names. */
export function createGallery({ container, dbName, prefix, max, describe }) {
  const store = new RecordingStore("images", { dbName, kinds: ["images"] });
  let kept = []; // newest first

  function drop(image) {
    URL.revokeObjectURL(image.url);
    store.remove(image.id).catch(() => {});
  }

  /** keep: also store it, not only while this page is open. */
  function add(canvas, { freqHz, keep }) {
    const at = Date.now();
    const copy = document.createElement("canvas");
    copy.width = canvas.width;
    copy.height = canvas.height;
    copy.getContext("2d").drawImage(canvas, 0, 0);
    copy.toBlob((blob) => {
      if (!blob) return;
      const image = { id: `${at}-${Math.random().toString(36).slice(2, 8)}`, at, freqHz, blob };
      kept.unshift({ ...image, url: URL.createObjectURL(blob) });
      if (keep) store.put(image).catch(() => {}); // it stays in memory
      for (const old of kept.splice(max)) drop(old);
      render();
    });
  }

  function render() {
    container.innerHTML = "";
    for (const image of kept) {
      const name = `${formatDateTime(image.at)} · ${(image.freqHz / 1e6).toFixed(3)} MHz`;
      const item = document.createElement("div");
      item.className = "sstv-kept";
      const link = document.createElement("a");
      link.href = image.url;
      link.download = `sdr-web-${prefix}-${new Date(image.at).toISOString().slice(0, 19).replace(/\D/g, "")}.png`;
      link.title = t("Baixar PNG");
      const img = document.createElement("img");
      img.src = image.url;
      img.alt = describe(formatDateTime(image.at));
      link.append(img);
      const text = document.createElement("span");
      text.textContent = name;
      const del = document.createElement("button");
      del.type = "button";
      del.className = "btn btn-ghost btn-xs";
      del.textContent = "×";
      del.setAttribute("aria-label", t("Excluir {name}", { name: img.alt }));
      del.addEventListener("click", () => {
        kept = kept.filter((k) => k !== image);
        drop(image);
        render();
      });
      item.append(link, text, del);
      container.append(item);
    }
  }

  store
    .all()
    .then((saved) => {
      kept = [...kept, ...saved.map((s) => ({ ...s, url: URL.createObjectURL(s.blob) }))].sort((a, b) => b.at - a.at);
      render();
    })
    .catch(() => {}); // no storage: the images of this visit stay in memory
  onLanguageChange(render);

  return { add };
}
