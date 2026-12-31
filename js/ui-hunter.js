// Hunter tab: a hunt that needs no knowledge of frequencies, and cards that explain what it found
import { $, setActive } from "./dom.js";
import { Hunter } from "./hunter.js";
import { formatNumber, formatTime, onLanguageChange, t } from "./i18n.js";
import { state } from "./state.js";
import { bandUse } from "./ui-sweep.js";

const RENDER_MS = 500;
const MAX_ITEMS = 50;
const CLIP_PCT = 0.5;

const mhz = (hz, digits = 3) => formatNumber(hz / 1e6, digits, digits);
const code = (item) => (item.code === undefined ? "" : t("código {code}", { code: item.code.toString(16).toUpperCase() }));

/**
 * In the order they are shown. count(n) names what was found. about: for someone who has never heard of it.
 * listen: a click on an item tunes to it. The channels of pagers are left out, as their messages are private.
 */
const KINDS = {
  aircraft: {
    title: () => t("Aviões"),
    about: () => t("Aviões informam por rádio a posição, a altitude e a velocidade, em 1090 MHz. Abra o radar para vê-los no mapa."),
    label: (i) => i.name || i.id,
    detail: (i) => (i.distanceKm === undefined ? "" : t("a {km} km", { km: formatNumber(Math.round(i.distanceKm)) })),
    radar: true,
  },
  ship: {
    title: () => t("Navios"),
    about: () => t("Navios e barcos informam a posição e o rumo por rádio (AIS)."),
    label: (i) => i.name || `MMSI ${i.id}`,
    listen: true,
  },
  sonde: {
    title: () => t("Balões meteorológicos"),
    about: () => t("Um balão sobe até uns 30 km medindo o ar e envia a posição por rádio enquanto voa."),
    label: (i) => i.name,
    detail: (i) => (i.altitudeM === undefined ? "" : t("{m} m de altitude", { m: formatNumber(Math.round(i.altitudeM)) })),
    listen: true,
  },
  aprs: {
    title: () => t("Radioamadores (APRS)"),
    about: () => t("Radioamadores trocam posições e mensagens curtas em uma rede aberta chamada APRS."),
    label: (i) => i.name,
    listen: true,
  },
  fm: {
    title: () => t("Rádios FM"),
    about: () => t("Emissoras de rádio comuns. O nome aparece quando a emissora o transmite junto com o som."),
    label: (i) => i.name || t("Emissora sem nome"),
    where: (i) => `${mhz(i.freqHz, 1)} MHz`,
    listen: true,
  },
  airdata: {
    title: () => t("Mensagens de aviões"),
    about: () => t("Aviões e empresas aéreas trocam mensagens de texto automáticas por rádio (ACARS e VDL2)."),
    label: (i) => i.system,
    listen: true,
  },
  aviation: {
    title: () => t("Conversas da aviação"),
    about: () => t("Canal na faixa em que pilotos e torres conversam. As falas são curtas: pode ser preciso esperar."),
    listen: true,
  },
  sensor: {
    title: () => t("Sensores sem fio"),
    about: () => t("Termômetros e estações de tempo domésticas enviam medidas a cada minuto, mais ou menos, em 433 MHz."),
    label: (i) => i.name,
    detail: (i) => (Number.isFinite(i.tempC) ? `${formatNumber(i.tempC, 1, 1)} °C` : ""),
    listen: true,
  },
  dmr: {
    title: () => t("Rádio digital DMR"),
    about: () => t("Rádios digitais de empresas, serviços e radioamadores. O SDR Web mostra só dados técnicos, sem abrir a voz."),
    detail: code,
    listen: true,
  },
  p25: {
    title: () => t("Rádio digital P25"),
    about: () => t("Rádio digital comum em segurança pública e serviços. O SDR Web mostra só dados técnicos, sem abrir a voz."),
    detail: code,
    listen: true,
  },
  nxdn: {
    title: () => t("Rádio digital NXDN"),
    about: () => t("Rádio digital usado por empresas e serviços. O SDR Web mostra só dados técnicos, sem abrir a voz."),
    detail: (i) => (i.code === undefined ? "" : t("código {code}", { code: i.code })),
    listen: true,
  },
  analog: {
    title: () => t("Rádios de voz com subtom"),
    about: () => t("Rádios comuns ou repetidoras. O subtom é um som grave que abre só os rádios do mesmo grupo."),
    detail: (i) => i.subtone,
    listen: true,
  },
  ham: {
    title: () => t("Faixa de radioamador"),
    about: () => t("Canal em uma faixa reservada a radioamadores, que conversam e fazem experiências."),
    listen: true,
  },
  marine: {
    title: () => t("Rádio marítimo"),
    about: () => t("Canal na faixa usada por barcos, portos e marinas."),
    listen: true,
  },
  pager: {
    title: () => t("Pagers"),
    about: () => t("Redes que enviam avisos curtos a aparelhos de bolso, ainda usadas em hospitais. As mensagens são privadas e não aparecem aqui."),
  },
  cell: {
    title: () => t("Telefonia celular"),
    about: () => t("Antenas de celular perto de você. O conteúdo é cifrado: dá para ver que existe, mas não o que passa."),
    label: rangeOf,
  },
  tv: {
    title: () => t("TV digital"),
    about: () => t("Canais de TV aberta. O SDR Web não mostra a imagem."),
    label: rangeOf,
  },
  wireless: {
    title: () => t("Aparelhos sem fio"),
    about: () => t("Muitos sinais curtos em uma faixa de uso livre: medidores, alarmes, controles e outros aparelhos."),
    label: rangeOf,
  },
};

function rangeOf(i) {
  return `${mhz(i.lowHz, 0)}–${mhz(i.highHz, 0)} MHz`;
}

const CERTAINTIES = { confirmed: () => t("confirmado"), probable: () => t("provável"), unknown: () => "" };
const HINTS = {
  confirmed: () => t("Um decodificador leu o sinal."),
  probable: () => t("Palpite pela faixa e pelo formato do sinal."),
  unknown: () => "",
};

/**
 * radio, sweepRadio: see Hunter. tuneTo(freqHz, mode, bandwidthHz) ends the hunt on something found.
 * onEnd(text, detail) describes a hunt that ended.
 */
export function createHunterPanel({ radio, sweepRadio, isRecording, isConnecting, connectDevice, beforeStart, openRadar, openTab, tuneTo, onEnd, showError, hideError }) {
  const btn = $("btnHuntToggle");
  const quick = $("btnQuickHunt");
  const cards = $("huntCards");
  const status = $("huntStatus");
  const progress = $("huntProgress");
  const topBadge = $("scanTopBadge");
  let busy = false;
  let timer = null;
  let source = null; // what the findings came from: a radio or the Demo
  let wasActive = false;

  const hunter = new Hunter({
    radio,
    sweepRadio,
    onChange: () => {
      if (wasActive && !hunter.active) ended();
      if (hunter.active !== wasActive) {
        wasActive = hunter.active;
        render();
      } else timer ??= setTimeout(render, RENDER_MS);
    },
    onError: (err) => showError(t("A caça parou: {error}", { error: err.message })),
  });
  const { findings } = hunter;

  const found = () => [...findings.kinds.keys()].filter((kind) => kind !== "unknown");
  const minutes = () => Math.max(1, Math.round((Date.now() - hunter.startedAt) / 60_000));

  function ended() {
    const confirmed = found().filter((kind) => findings.certaintyOf(kind) === "confirmed");
    const names = confirmed.map((kind) => `${KINDS[kind].title()}: ${findings.kinds.get(kind).items.size}`);
    onEnd(t("Caça de {n} min", { n: minutes() }), names.join(" · ") || t("nada confirmado"));
  }

  function statusText() {
    if (!hunter.active) {
      if (!hunter.startedAt) return t("Pronto para começar.");
      return findings.size ? t("Caça parada. As descobertas continuam abaixo.") : t("Caça parada.");
    }
    if (!hunter.running) return t("Parando...");
    const { visit, range, sweep } = hunter;
    const doing = range
      ? t("varrendo de {from} a {to} MHz · {pct}%", { from: mhz(range[0], 0), to: mhz(range[1], 0), pct: Math.floor(100 * sweep.progress) })
      : visit
        ? t("escutando {mhz} MHz", { mhz: mhz(visit.freqHz) })
        : t("preparando o rádio");
    return t("Volta {n}: {doing}", { n: hunter.round || 1, doing });
  }

  function renderStatus() {
    btn.textContent = hunter.active ? t("■ Parar caça") : t("▶ Caçar sinais");
    btn.classList.toggle("btn-danger", hunter.active);
    btn.classList.toggle("btn-primary", !hunter.active);
    setActive(quick, hunter.active);
    status.textContent = statusText();
    progress.classList.toggle("hidden", !hunter.range);
    progress.value = hunter.sweep.progress;
    if (hunter.active) $("scanTopState").textContent = t("CAÇA");
    if (hunter.active || topBadge.dataset.hunt) topBadge.classList.toggle("hidden", !hunter.active);
    topBadge.dataset.hunt = hunter.active ? "1" : "";
    $("huntClip").classList.toggle("hidden", !hunter.sweep.results.some((r) => r.clipPct > CLIP_PCT));
    $("btnHuntClear").classList.toggle("hidden", !findings.size);
  }

  function createItem(kind, item) {
    const { label, detail, where = (i) => `${mhz(i.freqHz)} MHz`, listen } = KINDS[kind] ?? { listen: true };
    const row = document.createElement(listen ? "button" : "div");
    row.className = "hit-item";
    row.dataset.key = `${kind}|${item.id}`;
    if (listen) {
      row.type = "button";
      row.title = t("Sintonizar {mhz} MHz", { mhz: (item.freqHz / 1e6).toFixed(3) });
      row.addEventListener("click", () => {
        hideError();
        tuneTo(item.freqHz, item.mode, item.bandwidthHz);
      });
    }
    const top = document.createElement("div");
    top.className = "hit-top";
    const name = label?.(item);
    const times = item.count === 1 ? t("1 vez") : t("{n} vezes", { n: formatNumber(item.count) });
    top.append(
      Object.assign(document.createElement("span"), { textContent: name || where(item) }),
      Object.assign(document.createElement("span"), { textContent: formatTime(item.lastAt) })
    );
    const unsure = item.certainty !== findings.certaintyOf(kind) && CERTAINTIES[item.certainty]();
    const use = kind === "unknown" && bandUse(item.freqHz);
    const sub = [name && listen && where(item), detail?.(item), use && t("faixa: {use}", { use }), unsure, times];
    row.append(top, Object.assign(document.createElement("div"), { className: "hit-sub", textContent: sub.filter(Boolean).join(" · ") }));
    return row;
  }

  const itemsOf = (kind) => {
    const all = [...(findings.kinds.get(kind)?.items.values() ?? [])];
    // Aircraft and ships: the newest first. Channels: in the order of the dial
    const recent = kind === "aircraft" || kind === "ship";
    return all.sort((a, b) => (recent ? b.lastAt - a.lastAt : a.freqHz - b.freqHz)).slice(0, MAX_ITEMS).map((item) => createItem(kind, item));
  };

  function createCard(kind) {
    const { title, about, radar } = KINDS[kind];
    const certainty = findings.certaintyOf(kind);
    const card = document.createElement("article");
    card.className = "hunt-card";
    Object.assign(card.dataset, { kind, certainty });
    const top = document.createElement("div");
    top.className = "hunt-top";
    top.append(
      Object.assign(document.createElement("strong"), { textContent: `${title()} (${findings.kinds.get(kind).items.size})` }),
      Object.assign(document.createElement("span"), { textContent: CERTAINTIES[certainty](), title: HINTS[certainty]() })
    );
    const items = Object.assign(document.createElement("div"), { className: "hunt-items" });
    items.append(...itemsOf(kind));
    card.append(top, Object.assign(document.createElement("p"), { textContent: about() }), items);
    if (radar) {
      const open = Object.assign(document.createElement("button"), { type: "button", className: "btn btn-ghost btn-xs", textContent: t("Ver no radar") });
      open.dataset.key = "radar";
      open.addEventListener("click", openRadar);
      card.append(open);
    }
    return card;
  }

  function render() {
    clearTimeout(timer);
    timer = null;
    renderStatus();
    const panel = $("tab-hunter");
    // Rebuilding would take the keyboard focus and the position of the lists away
    const focused = panel.contains(document.activeElement) ? document.activeElement.dataset.key : null;
    const scrolls = new Map([...cards.children].map((c) => [c.dataset.kind, c.querySelector(".hunt-items")?.scrollTop]));
    const order = Object.keys(KINDS);
    const sure = (kind) => (findings.certaintyOf(kind) === "confirmed" ? 0 : 1);
    const kinds = found().sort((a, b) => sure(a) - sure(b) || order.indexOf(a) - order.indexOf(b));
    cards.replaceChildren(...kinds.map(createCard));
    for (const card of cards.children) if (scrolls.get(card.dataset.kind)) card.querySelector(".hunt-items").scrollTop = scrolls.get(card.dataset.kind);

    const unknown = findings.kinds.get("unknown")?.items.size ?? 0;
    const list = $("huntUnknownList");
    const at = list.scrollTop;
    $("huntUnknown").classList.toggle("hidden", !unknown);
    $("huntUnknownTitle").textContent = t("Ainda sem identificação ({n})", { n: unknown });
    list.replaceChildren(...itemsOf("unknown"));
    list.scrollTop = at;
    $("huntHidden").classList.toggle("hidden", !hunter.hidden);
    $("huntHidden").textContent = t("Sinais estreitos ou de provável interferência escondidos: {n}. Para vê-los, use Scanner → Varredura.", { n: hunter.hidden });
    if (focused) [...panel.querySelectorAll("[data-key]")].find((el) => el.dataset.key === focused)?.focus({ preventScroll: true });
  }

  async function start() {
    hideError();
    if (state.deviceType === "replay") return showError(t("A caça precisa de um rádio: uma captura I/Q tem frequência fixa."));
    if (isRecording()) return showError(t("Pare a gravação antes de caçar: a frequência vai mudar o tempo todo."));
    if (!state.device) {
      await connectDevice("demo");
      if (!state.device) return;
      showError(t("Nenhum rádio conectado: a caça está no Demo, com sinais simulados. Para sinais reais, conecte o HackRF ou o RTL-SDR."));
    }
    const now = state.deviceType === "demo" ? "demo" : "radio";
    if (now !== source) hunter.clear(); // simulated signals must not be mixed with the real ones
    source = now;
    await beforeStart();
    await hunter.start();
  }

  async function toggle() {
    if (hunter.active) return hunter.stop();
    if (busy || isConnecting()) return;
    busy = true;
    try {
      await start();
    } finally {
      busy = false;
    }
  }

  btn.addEventListener("click", toggle);
  quick.addEventListener("click", () => {
    openTab();
    if (!hunter.active) toggle();
  });
  $("btnHuntClear").addEventListener("click", () => {
    hunter.clear();
    render();
  });
  onLanguageChange(render);
  render();

  return {
    hunter,
    /** The distance is only known after two messages of the same aircraft. */
    noteAircraft(icao, distanceKm) {
      const item = findings.kinds.get("aircraft")?.items.get(icao);
      if (item && Number.isFinite(distanceKm)) item.distanceKm = distanceKm;
    },
  };
}
