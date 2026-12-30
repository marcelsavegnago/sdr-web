// Memory Bank / Bookmarks with localStorage persistence + JSON/CSV import/export
import { t } from "./i18n.js";

export const MEMORIES_STORAGE_KEY = "sdr-web-memories-v1";

const VALID_MODES = new Set(["WFM", "NFM", "AM", "USB", "LSB", "CW"]);

const DEFAULT_BW_BY_MODE = {
  WFM: 180_000,
  NFM: 12_500,
  AM: 8_000,
  USB: 2_700,
  LSB: 2_700,
  CW: 500,
};

export const DEFAULT_MEMORIES = Object.freeze([
  {
    id: "mem-sbrp-app",
    name: "Aviação SBRP App",
    freqHz: 119_750_000,
    mode: "AM",
    bandwidthHz: 8_000,
    group: "Aviação",
    scan: true,
    notes: "Aproximação Ribeirão Preto (SBRP)",
  },
  {
    id: "mem-adsb-1090",
    name: "ADS-B 1090 MHz",
    freqHz: 1_090_000_000,
    mode: "AM",
    bandwidthHz: 8_000,
    group: "Aviação",
    scan: false,
    sampleRate: 2_000_000,
    adsb: true,
    notes: "Mode-S DF17 Radar de Aeronaves (2 MSPS)",
  },
  {
    id: "mem-acars-br",
    name: "ACARS Brasil",
    freqHz: 131_550_000,
    mode: "AM",
    bandwidthHz: 8_000,
    group: "Aviação",
    scan: false,
    notes: "ACARS MSK 2400 baud",
  },
  {
    id: "mem-sbrp-twr",
    name: "Aviação SBRP TWR",
    freqHz: 126_800_000,
    mode: "AM",
    bandwidthHz: 8_000,
    group: "Aviação",
    scan: true,
    notes: "Torre Ribeirão Preto (SBRP)",
  },
  {
    id: "mem-fm-995",
    name: "Rádio FM 99.5",
    freqHz: 99_500_000,
    mode: "WFM",
    bandwidthHz: 180_000,
    group: "FM",
    scan: false,
    notes: "FM Comercial + RDS Demo",
  },
  {
    id: "mem-aprs-br",
    name: "APRS Brasil",
    freqHz: 145_570_000,
    mode: "NFM",
    bandwidthHz: 12_500,
    group: "Digital",
    scan: true,
    notes: "AFSK 1200 baud AX.25",
  },
  {
    id: "mem-ais",
    name: "AIS (navios)",
    freqHz: 161_975_000,
    mode: "NFM",
    bandwidthHz: 25_000,
    group: "Digital",
    scan: false,
    notes: "Decodifica 161,975 e 162,025 MHz ao mesmo tempo",
  },
  {
    id: "mem-pocsag-dapnet",
    name: "POCSAG DAPNET",
    freqHz: 439_987_500,
    mode: "NFM",
    bandwidthHz: 12_500,
    group: "Digital",
    scan: false,
    notes: "Rede de pagers de radioamadores. No Demo, sinal simulado",
  },
  {
    id: "mem-vdl2",
    name: "VDL2 (aviação)",
    freqHz: 136_975_000,
    mode: "AM",
    bandwidthHz: 20_000,
    group: "Digital",
    scan: false,
    notes: "Mensagens digitais entre aviões e solo. No Demo, sinal simulado",
  },
  {
    id: "mem-rs41",
    name: "Radiossondas (RS41)",
    freqHz: 403_000_000,
    mode: "NFM",
    bandwidthHz: 12_500,
    group: "Digital",
    scan: false,
    notes: "Balões meteorológicos, de 400 a 406 MHz. No Demo, sinal simulado",
  },
  {
    id: "mem-ft8-20m",
    name: "FT8 20 m",
    freqHz: 14_074_000,
    mode: "USB",
    bandwidthHz: 3_000,
    group: "Digital",
    scan: false,
    notes: "Radioamadores do mundo todo, mais ativo de dia. No Demo, sinal simulado",
  },
  {
    id: "mem-ft8-40m",
    name: "FT8 40 m",
    freqHz: 7_074_000,
    mode: "USB",
    bandwidthHz: 3_000,
    group: "Digital",
    scan: false,
    notes: "Radioamadores do mundo todo, mais ativo à noite",
  },
  {
    id: "mem-ham-vhf",
    name: "HAM VHF Simplex",
    freqHz: 146_520_000,
    mode: "NFM",
    bandwidthHz: 12_500,
    group: "HAM",
    scan: true,
    notes: "Chamada nacional 2m FM",
  },
  {
    id: "mem-ham-uhf",
    name: "HAM UHF",
    freqHz: 438_950_000,
    mode: "NFM",
    bandwidthHz: 12_500,
    group: "HAM",
    scan: true,
    notes: "Faixa 70cm FM",
  },
  {
    id: "mem-ism-43392",
    name: "ISM 433.92 MHz (Sensores)",
    freqHz: 433_920_000,
    mode: "AM",
    bandwidthHz: 20_000,
    group: "ISM",
    scan: false,
    notes: "Sensores meteorológicos OOK/PPM (temperatura/umidade)",
  },
  {
    id: "mem-iss-sstv",
    name: "ISS SSTV 437.550 MHz",
    freqHz: 437_550_000,
    mode: "NFM",
    bandwidthHz: 16_000,
    group: "Satélites",
    scan: false,
    notes: "Estação Espacial Internacional · SSTV (PD120 / Robot 36)",
  },
  {
    id: "mem-meteor",
    name: "Meteor-M N2-4 137.900 MHz",
    freqHz: 137_900_000,
    mode: "NFM",
    bandwidthHz: 38_000,
    group: "Satélites",
    scan: false,
    notes: "Fotos da Terra (LRPT), só enquanto o satélite passa",
  },
  {
    id: "mem-noaa-19",
    name: "NOAA APT 137.100 MHz (só Demo)",
    freqHz: 137_100_000,
    mode: "NFM",
    bandwidthHz: 38_000,
    group: "Satélites",
    scan: false,
    notes: "Sinal simulado: a NOAA desligou os satélites APT (15, 18 e 19) em 2025",
  },
  {
    id: "mem-aprs-demo",
    name: "APRS Demo",
    freqHz: 144_390_000,
    mode: "NFM",
    bandwidthHz: 12_500,
    group: "Demo",
    scan: false,
    notes: "Sinal simulado. É também a frequência de APRS da América do Norte",
  },
  {
    id: "mem-cw-demo",
    name: "Beacon CW Demo",
    freqHz: 144_100_000,
    mode: "CW",
    bandwidthHz: 500,
    group: "Demo",
    scan: false,
    notes: "Morse CW 17 WPM",
  },
  {
    id: "mem-ssb-demo",
    name: "SSB Demo",
    freqHz: 144_200_000,
    mode: "USB",
    bandwidthHz: 2_700,
    group: "Demo",
    scan: false,
    notes: "Subfaixa SSB 2m",
  },
]);

const DEFAULT_TEXTS = new Set(["Geral", "Faixa", ...DEFAULT_MEMORIES.flatMap((m) => [m.name, m.group])]);

/** The channels that come with the app are stored in Portuguese; what the user typed is shown as is. */
export const memoryText = (text) => (DEFAULT_TEXTS.has(text) ? t(text) : text);

/** The inverse, so that editing a built-in channel does not split its group in two. */
export const storedMemoryText = (text) => [...DEFAULT_TEXTS].find((known) => t(known) === text) ?? text;

function generateId() {
  return "mem-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 7);
}

export function normalizeMemory(raw) {
  if (!raw || typeof raw !== "object") return null;
  let freqHz = Number(raw.freqHz ?? raw.freq_hz);
  if ((!Number.isFinite(freqHz) || freqHz <= 0) && raw.freq_mhz !== undefined) {
    freqHz = Number(raw.freq_mhz) * 1e6;
  }
  if (!Number.isFinite(freqHz) || freqHz < 100_000 || freqHz > 6_000_000_000) {
    return null;
  }
  freqHz = Math.round(freqHz);

  const modeRaw = String(raw.mode || "NFM").trim().toUpperCase();
  const mode = VALID_MODES.has(modeRaw) ? modeRaw : "NFM";

  let bandwidthHz = Number(raw.bandwidthHz ?? raw.bandwidth_hz);
  if (!Number.isFinite(bandwidthHz) || bandwidthHz < 100 || bandwidthHz > 250_000) {
    bandwidthHz = DEFAULT_BW_BY_MODE[mode];
  } else {
    bandwidthHz = Math.round(bandwidthHz);
  }

  const name = String(raw.name || `${(freqHz / 1e6).toFixed(3)} MHz`).trim().slice(0, 64);
  const group = String(raw.group || "Geral").trim().slice(0, 32) || "Geral";
  const notes = String(raw.notes || "").trim().slice(0, 160);

  let scan = false;
  if (typeof raw.scan === "boolean") scan = raw.scan;
  else if (typeof raw.scan === "string") {
    const s = raw.scan.trim().toLowerCase();
    scan = s === "true" || s === "1" || s === "yes" || s === "sim";
  } else if (typeof raw.scan === "number") {
    scan = raw.scan !== 0;
  }

  const id = raw.id && typeof raw.id === "string" ? raw.id.trim() : generateId();
  const res = { id, name, freqHz, mode, bandwidthHz, group, scan, notes };
  const sr = Number(raw.sampleRate ?? raw.sample_rate);
  if (Number.isFinite(sr) && sr >= 250_000 && sr <= 20_000_000) res.sampleRate = Math.round(sr);
  if (raw.adsb === true || raw.adsb === "true") res.adsb = true;
  return res;
}

function dedupeKey(mem) {
  return `${mem.freqHz}:${mem.mode}`;
}

// RFC 4180 compliant CSV parser (handles quoted commas, escaped quotes, CRLF/LF)
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((cell) => cell.trim() !== ""));
}

function csvEscape(val) {
  const s = String(val ?? "");
  if (s.includes(",") || s.includes('"') || s.includes("\n") || s.includes("\r")) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

export class MemoryStore {
  constructor(options = {}) {
    this.key = options.key || MEMORIES_STORAGE_KEY;
    this.storage =
      options.storage !== undefined
        ? options.storage
        : typeof globalThis.localStorage !== "undefined"
          ? globalThis.localStorage
          : null;
    this._items = [];
    this._listeners = new Set();
    this._load();
  }

  _load() {
    if (this.storage) {
      try {
        const raw = this.storage.getItem(this.key);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            const valid = parsed.map(normalizeMemory).filter(Boolean);
            if (valid.length > 0) {
              let merged = false;
              // The NOAA APT satellites were shut down in 2025: relabel the old preset
              // unless the user renamed it.
              const noaa = valid.find((m) => m.id === "mem-noaa-19" && m.name === "NOAA 19 APT 137.100 MHz");
              if (noaa) {
                const { name, notes } = DEFAULT_MEMORIES.find((m) => m.id === noaa.id);
                Object.assign(noaa, { name, notes });
                merged = true;
              }
              // The APRS preset had the North American frequency: fix it unless the user changed it.
              const aprs = valid.find((m) => m.id === "mem-aprs-br" && m.name === "APRS Brasil" && m.freqHz === 144_390_000);
              if (aprs) {
                aprs.freqHz = DEFAULT_MEMORIES.find((m) => m.id === aprs.id).freqHz;
                merged = true;
              }
              // The ISS moved its images to UHF in 2026
              const iss = valid.find((m) => m.id === "mem-iss-sstv" && m.name === "ISS SSTV 145.800 MHz" && m.freqHz === 145_800_000);
              if (iss) {
                const { name, freqHz, bandwidthHz } = DEFAULT_MEMORIES.find((m) => m.id === iss.id);
                Object.assign(iss, { name, freqHz, bandwidthHz });
                merged = true;
              }
              for (const preset of DEFAULT_MEMORIES) {
                const exists = valid.some(
                  (m) =>
                    m.id === preset.id ||
                    (m.freqHz === preset.freqHz && m.name === preset.name)
                );
                if (!exists) {
                  valid.push({ ...preset });
                  merged = true;
                }
              }
              this._items = valid;
              if (merged) this._save();
              return;
            }
          }
        }
      } catch {
        // Fallback to defaults on corrupted storage
      }
    }
    this._items = DEFAULT_MEMORIES.map((m) => ({ ...m }));
    this._save();
  }

  _save() {
    if (this.storage) {
      try {
        this.storage.setItem(this.key, JSON.stringify(this._items));
      } catch {
        // Ignore quota errors
      }
    }
    for (const fn of this._listeners) {
      try {
        fn(this.getAll());
      } catch {
        // Ignore listener error
      }
    }
  }

  onChange(fn) {
    this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  }

  getAll() {
    return this._items.map((m) => ({ ...m }));
  }

  getById(id) {
    const found = this._items.find((m) => m.id === id);
    return found ? { ...found } : null;
  }

  getGroups() {
    const set = new Set(this._items.map((m) => m.group));
    return Array.from(set).sort((a, b) => a.localeCompare(b, "pt-BR"));
  }

  filter({ group = "ALL", query = "", scanOnly = false } = {}) {
    const q = String(query || "").trim().toLowerCase();
    return this._items
      .filter((m) => {
        if (scanOnly && !m.scan) return false;
        if (group && group !== "ALL" && m.group !== group) return false;
        if (q) {
          const mhz = (m.freqHz / 1e6).toFixed(3);
          const hay = `${m.name} ${memoryText(m.name)} ${m.group} ${memoryText(m.group)} ${m.mode} ${mhz} ${m.notes}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .map((m) => ({ ...m }));
  }

  add(entry) {
    const mem = normalizeMemory({ ...entry, id: entry?.id || generateId() });
    if (!mem) throw new Error(t("Memória inválida: frequência fora da faixa."));
    this._items.push(mem);
    this._save();
    return { ...mem };
  }

  update(id, patch) {
    const idx = this._items.findIndex((m) => m.id === id);
    if (idx === -1) return null;
    const merged = normalizeMemory({ ...this._items[idx], ...patch, id });
    if (!merged) return null;
    this._items[idx] = merged;
    this._save();
    return { ...merged };
  }

  remove(id) {
    const before = this._items.length;
    this._items = this._items.filter((m) => m.id !== id);
    if (this._items.length !== before) {
      this._save();
      return true;
    }
    return false;
  }

  indexOf(id) {
    return this._items.findIndex((m) => m.id === id);
  }

  /** Put a removed memory back where it was. */
  restore(entry, index) {
    const mem = normalizeMemory(entry);
    if (!mem || this.indexOf(mem.id) !== -1) return false;
    this._items.splice(Math.max(0, Math.min(this._items.length, index)), 0, mem);
    this._save();
    return true;
  }

  toggleScan(id) {
    const idx = this._items.findIndex((m) => m.id === id);
    if (idx === -1) return null;
    this._items[idx] = { ...this._items[idx], scan: !this._items[idx].scan };
    this._save();
    return { ...this._items[idx] };
  }

  resetDefaults() {
    this._items = DEFAULT_MEMORIES.map((m) => ({ ...m }));
    this._save();
    return this.getAll();
  }

  exportJson() {
    return JSON.stringify(
      {
        version: 1,
        exportedAt: new Date().toISOString(),
        memories: this._items,
      },
      null,
      2
    );
  }

  importJson(jsonText, { merge = true } = {}) {
    const parsed = JSON.parse(jsonText);
    const list = Array.isArray(parsed) ? parsed : parsed?.memories;
    if (!Array.isArray(list)) {
      throw new Error(t("Formato JSON inválido: esperado array de memórias."));
    }
    return this._importList(list, merge);
  }

  exportCsv() {
    const header = "name,freq_hz,freq_mhz,mode,bandwidth_hz,group,scan,notes";
    const lines = this._items.map((m) =>
      [
        csvEscape(m.name),
        m.freqHz,
        (m.freqHz / 1e6).toFixed(6),
        csvEscape(m.mode),
        m.bandwidthHz,
        csvEscape(m.group),
        m.scan ? "true" : "false",
        csvEscape(m.notes),
      ].join(",")
    );
    return [header, ...lines].join("\n");
  }

  importCsv(csvText, { merge = true } = {}) {
    const rows = parseCsv(String(csvText || ""));
    if (rows.length < 2) {
      throw new Error(t("CSV vazio ou sem registros."));
    }
    const headers = rows[0].map((h) => h.trim().toLowerCase());
    const objects = [];
    for (let i = 1; i < rows.length; i++) {
      const row = rows[i];
      const obj = {};
      for (let c = 0; c < headers.length; c++) {
        obj[headers[c]] = row[c] ?? "";
      }
      objects.push(obj);
    }
    return this._importList(objects, merge);
  }

  _importList(rawList, merge) {
    const existingKeys = new Set(merge ? this._items.map(dedupeKey) : []);
    const nextItems = merge ? [...this._items] : [];
    let added = 0;
    let skipped = 0;

    for (const raw of rawList) {
      const mem = normalizeMemory({ ...raw, id: generateId() });
      if (!mem) {
        skipped++;
        continue;
      }
      const key = dedupeKey(mem);
      if (existingKeys.has(key)) {
        skipped++;
        continue;
      }
      existingKeys.add(key);
      nextItems.push(mem);
      added++;
    }

    this._items = nextItems;
    this._save();
    return { added, skipped, total: this._items.length };
  }
}
