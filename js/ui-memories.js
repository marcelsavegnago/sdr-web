// Memories tab: list, editor, import and export
import { onLanguageChange, t } from "./i18n.js";
import { $, escapeHtml, triggerDownload } from "./dom.js";
import { MODE_CONFIG } from "./dsp.js";
import { memoryText, storedMemoryText } from "./memories.js";
import { state } from "./state.js";

export function createMemoriesPanel({
  memoryStore,
  spectrumView,
  tuneToMemory,
  getTunedFreqHz,
}) {
  const memCount = $("memCount");
  const btnAddMemCurrent = $("btnAddMemCurrent");
  const btnExportMemJson = $("btnExportMemJson");
  const btnExportMemCsv = $("btnExportMemCsv");
  const btnImportMem = $("btnImportMem");
  const memImportFile = $("memImportFile");
  const memForm = $("memForm");
  const memEditId = $("memEditId");
  const memNameInput = $("memNameInput");
  const memFreqInput = $("memFreqInput");
  const memModeInput = $("memModeInput");
  const memBwInput = $("memBwInput");
  const memGroupInput = $("memGroupInput");
  const memScanInput = $("memScanInput");
  const btnCancelMemForm = $("btnCancelMemForm");
  const memGroupFilter = $("memGroupFilter");
  const memSearchInput = $("memSearchInput");
  const memList = $("memList");
  const memFeedback = $("memFeedback");

  const scanGroupSelect = $("scanGroupSelect");

  function showMemFeedback(msg, isError = false, onUndo = null) {
    memFeedback.textContent = msg;
    memFeedback.style.color = isError ? "#fb7185" : "#34d399";
    if (onUndo) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-ghost btn-xs";
      btn.textContent = t("Desfazer");
      btn.addEventListener("click", onUndo);
      memFeedback.append(" ", btn);
    }
    memFeedback.classList.remove("hidden");
    clearTimeout(showMemFeedback._t);
    showMemFeedback._t = setTimeout(() => memFeedback.classList.add("hidden"), onUndo ? 10_000 : 4500);
  }

  function refreshGroupSelects() {
    const groups = memoryStore.getGroups();
    for (const sel of [memGroupFilter, scanGroupSelect]) {
      const prev = sel.value || "ALL";
      sel.innerHTML = `<option value="ALL">${t("Todos os grupos")}</option>`;
      for (const g of groups) {
        const opt = document.createElement("option");
        opt.value = g;
        opt.textContent = memoryText(g);
        sel.appendChild(opt);
      }
      sel.value = groups.includes(prev) ? prev : "ALL";
    }
  }

  function renderMemories() {
    const all = memoryStore.getAll();
    memCount.textContent = String(all.length);
    spectrumView.setState({ memories: all });
    refreshGroupSelects();

    const filtered = memoryStore.filter({
      group: memGroupFilter.value,
      query: memSearchInput.value,
    });

    if (filtered.length === 0) {
      memList.innerHTML = `<p class="empty-msg">${t("Nenhuma memória encontrada.")}</p>`;
      return;
    }

    memList.innerHTML = "";
    for (const m of filtered) {
      const name = memoryText(m.name);
      const item = document.createElement("div");
      item.className = "mem-item";
      item.innerHTML = `
        <button type="button" class="mem-main" title="${t("Sintonizar")}">
          <span class="mem-name">${escapeHtml(name)}</span>
          <span class="mem-meta">${(m.freqHz / 1e6).toFixed(3)} MHz · ${escapeHtml(m.mode)} · ${escapeHtml(memoryText(m.group))}</span>
        </button>
        <div class="mem-actions">
          <button type="button" class="mem-scan-btn ${m.scan ? "active" : ""}" data-act="scan" aria-pressed="${Boolean(m.scan)}" title="${t("Incluir no Scanner")}">SCAN</button>
          <button type="button" class="btn btn-ghost btn-xs" data-act="edit" title="${t("Editar")}" aria-label="${escapeHtml(t("Editar {name}", { name }))}">✎</button>
          <button type="button" class="btn btn-ghost btn-xs" data-act="del" title="${t("Excluir")}" aria-label="${escapeHtml(t("Excluir {name}", { name }))}">×</button>
        </div>
      `;
      item.querySelector(".mem-main").addEventListener("click", () => tuneToMemory(m));
      item.querySelector('[data-act="scan"]').addEventListener("click", () => {
        memoryStore.toggleScan(m.id);
      });
      item.querySelector('[data-act="edit"]').addEventListener("click", () => openMemoryForm(m));
      item.querySelector('[data-act="del"]').addEventListener("click", () => {
        const index = memoryStore.indexOf(m.id);
        const removed = memoryStore.getById(m.id);
        if (!memoryStore.remove(m.id)) return;
        showMemFeedback(t("“{name}” excluída.", { name }), false, () => {
          memoryStore.restore(removed, index);
          showMemFeedback(t("“{name}” restaurada.", { name }));
        });
      });
      memList.appendChild(item);
    }
  }

  function openMemoryForm(mem = null) {
    if (mem) {
      memEditId.value = mem.id;
      memNameInput.value = memoryText(mem.name);
      memFreqInput.value = (mem.freqHz / 1e6).toFixed(4);
      memModeInput.value = mem.mode;
      memBwInput.value = String(mem.bandwidthHz);
      memGroupInput.value = memoryText(mem.group);
      memScanInput.checked = Boolean(mem.scan);
    } else {
      const f = getTunedFreqHz();
      memEditId.value = "";
      memNameInput.value = `${(f / 1e6).toFixed(3)} MHz ${state.mode}`;
      memFreqInput.value = (f / 1e6).toFixed(4);
      memModeInput.value = state.mode;
      memBwInput.value = String(state.bandwidthHz);
      memGroupInput.value = t("Geral");
      memScanInput.checked = true;
    }
    memForm.classList.remove("hidden");
    memNameInput.focus();
  }

  btnAddMemCurrent.addEventListener("click", () => openMemoryForm(null));
  btnCancelMemForm.addEventListener("click", () => memForm.classList.add("hidden"));

  memForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const freqMhz = parseFloat(memFreqInput.value.replace(",", "."));
    if (!Number.isFinite(freqMhz) || freqMhz < 0.1 || freqMhz > 6000) {
      showMemFeedback(t("Frequência inválida (0.1–6000 MHz)."), true);
      return;
    }
    const payload = {
      name: storedMemoryText(memNameInput.value.trim()),
      freqHz: Math.round(freqMhz * 1e6),
      mode: memModeInput.value,
      bandwidthHz: Number(memBwInput.value) || MODE_CONFIG[memModeInput.value].defaultBw,
      group: storedMemoryText(memGroupInput.value.trim()) || "Geral",
      scan: memScanInput.checked,
    };
    if (memEditId.value) {
      memoryStore.update(memEditId.value, payload);
      showMemFeedback(t("Memória atualizada."));
    } else {
      memoryStore.add(payload);
      showMemFeedback(t("Memória salva."));
    }
    memForm.classList.add("hidden");
  });

  memGroupFilter.addEventListener("change", renderMemories);
  memSearchInput.addEventListener("input", renderMemories);

  btnExportMemJson.addEventListener("click", () => {
    triggerDownload("sdr-web-memories.json", memoryStore.exportJson(), "application/json");
  });

  btnExportMemCsv.addEventListener("click", () => {
    triggerDownload("sdr-web-memories.csv", memoryStore.exportCsv(), "text/csv;charset=utf-8");
  });

  btnImportMem.addEventListener("click", () => memImportFile.click());
  memImportFile.addEventListener("change", async () => {
    const file = memImportFile.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const isJson = file.name.toLowerCase().endsWith(".json") || text.trim().startsWith("{") || text.trim().startsWith("[");
      const res = isJson ? memoryStore.importJson(text, { merge: true }) : memoryStore.importCsv(text, { merge: true });
      showMemFeedback(t("Importado: +{added} novas ({skipped} ignoradas/duplicadas).", res));
    } catch (err) {
      showMemFeedback(t("Erro ao importar: {error}", { error: err.message }), true);
    } finally {
      memImportFile.value = "";
    }
  });

  memoryStore.onChange(renderMemories);
  onLanguageChange(renderMemories);

  return { renderMemories };
}
