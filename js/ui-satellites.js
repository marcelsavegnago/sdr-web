// Satellites card: next passes over the receiver, and tuning with Doppler correction
import { formatDayTime, formatNumber, formatTime, onLanguageChange, t } from "./i18n.js";
import { $, escapeHtml } from "./dom.js";
import { ORBITS_STALE_MS, OrbitStore, PassFollower, SATELLITES, compassIndex, epochOf, findPasses, lookAt, toSatrec } from "./satellites.js";
import { state } from "./state.js";

const STORAGE_KEY = "sdr-web-satellites-v1";
const HOURS = 24;
const TICK_MS = 500; // at most 90 Hz of Doppler change in UHF
const RECOMPUTE_MS = 10 * 60_000;

function loadChoices(storage) {
  const choices = { enabled: false, auto: false, on: {}, channel: {} };
  try {
    const saved = JSON.parse(storage.getItem(STORAGE_KEY));
    choices.enabled = saved.enabled === true;
    choices.auto = saved.auto === true;
    Object.assign(choices.on, saved.on);
    Object.assign(choices.channel, saved.channel);
  } catch {
    // Nothing saved yet, or storage blocked
  }
  return choices;
}

/** radio: see PassFollower. */
export function createSatellitesPanel({ radio, getReference, onReferenceChange, openReference, onPassStart, onPassEnd, showError }) {
  const badge = $("satBadge");
  const placeEl = $("satPlace");
  const btnLoad = $("btnSatLoad");
  const body = $("satBody");
  const statusEl = $("satStatus");
  const live = $("satLive");
  const list = $("satList");
  const options = $("satOptions");
  const autoToggle = $("satAutoToggle");

  const storage = globalThis.localStorage;
  const choices = loadChoices(storage);
  const orbits = new OrbitStore({
    storage,
    fetchText: async (url) => {
      const res = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.text();
    },
  });
  let passes = []; // { sat, channel, pass, satrec, freqAt }, by start time
  let computedAt = 0;
  let loading = false;
  let tickAt = 0;
  let shown = "";

  const isOn = (sat) => choices.on[sat.id] ?? sat.on;
  const channelOf = (sat) => sat.channels.find((c) => c.id === choices.channel[sat.id]) ?? sat.channels[0];
  const directions = () => [t("N"), t("NE"), t("L"), t("SE"), t("S"), t("SO"), t("O"), t("NO")];
  const direction = (azimuth) => directions()[compassIndex(azimuth)];
  const mhz = (hz, digits = 3) => formatNumber(hz / 1e6, digits, digits);

  const follower = new PassFollower({
    radio,
    onStart: (cur) => {
      onPassStart(cur);
      render();
    },
    onEnd: (cur, reason) => {
      onPassEnd(cur, reason);
      render();
    },
  });

  function save() {
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(choices));
    } catch {
      // Storage blocked: the choices last until the page is closed
    }
  }

  function compute() {
    const now = Date.now();
    computedAt = now;
    passes = [];
    if (!choices.enabled) return;
    const place = getReference();
    for (const sat of SATELLITES) {
      const omm = isOn(sat) && orbits.get(sat.id);
      const satrec = omm && toSatrec(omm);
      if (!satrec) continue;
      const channel = channelOf(sat);
      // The Demo and the captures do not move with the real satellites
      const freqAt = (ms) => {
        const real = state.deviceType === "hackrf" || state.deviceType === "rtlsdr";
        const doppler = (real && lookAt(satrec, place, ms)?.doppler) || 1;
        return Math.round((channel.freqHz * doppler) / 10) * 10;
      };
      for (const pass of findPasses(satrec, place, now, HOURS)) passes.push({ sat, channel, pass, satrec, place, freqAt });
    }
    passes.sort((a, b) => a.pass.start - b.pass.start);
  }

  async function update() {
    if (!choices.enabled) return;
    compute(); // at once, with what is already in this browser
    render();
    loading = true;
    renderStatus();
    await orbits.refresh(SATELLITES.filter(isOn).map((s) => s.id));
    loading = false;
    compute();
    render();
  }

  function renderStatus() {
    const wanted = SATELLITES.filter(isOn);
    const missing = wanted.filter((s) => !orbits.get(s.id));
    const old = wanted.some((s) => orbits.get(s.id) && Date.now() - epochOf(orbits.get(s.id)) > ORBITS_STALE_MS);
    statusEl.textContent = loading
      ? t("Buscando as órbitas…")
      : missing.length
        ? t("Não foi possível buscar a órbita de {names}. O aplicativo tenta de novo em até duas horas.", { names: missing.map((s) => s.name).join(", ") })
        : old
          ? t("As órbitas guardadas estão antigas, e os horários podem estar errados. Conecte à internet para atualizar.")
          : !wanted.length
            ? t("Marque ao menos um satélite.")
            : passes.length
              ? ""
              : t("Nenhuma passagem acima de 10° nas próximas 24 horas.");
  }

  function renderOptions() {
    options.innerHTML = "";
    for (const sat of SATELLITES) {
      const row = document.createElement("div");
      row.className = "sat-option";
      const label = document.createElement("label");
      label.className = "toggle-row";
      const check = document.createElement("input");
      check.type = "checkbox";
      check.checked = isOn(sat);
      check.dataset.sat = sat.id;
      const name = document.createElement("span");
      name.textContent = sat.name;
      label.append(check, name);
      const select = document.createElement("select");
      select.setAttribute("aria-label", t("Canal de {name}", { name: sat.name }));
      for (const c of sat.channels) {
        const option = document.createElement("option");
        option.value = c.id;
        option.textContent = `${t(c.label)} · ${mhz(c.freqHz)}`;
        select.append(option);
      }
      select.value = channelOf(sat).id;
      check.addEventListener("change", () => {
        choices.on[sat.id] = check.checked;
        save();
        update();
      });
      select.addEventListener("change", () => {
        choices.channel[sat.id] = select.value;
        save();
        const cur = follower.current;
        compute();
        render();
        const again = cur?.sat === sat && passes.find((p) => p.sat === sat && Date.now() >= p.pass.start);
        if (again) follow(again);
      });
      row.append(label, select);
      options.append(row);
    }
  }

  async function follow(item) {
    if (!state.device || state.deviceType === "replay") return showError(t("Conecte um rádio ou abra o Demo para acompanhar o satélite."));
    await follower.start(item, Date.now());
  }

  function renderList() {
    const now = Date.now();
    list.innerHTML = "";
    for (const item of passes.filter((p) => p.pass.end > now).slice(0, 12)) {
      const { sat, channel, pass } = item;
      const going = pass.start <= now;
      const el = document.createElement("div");
      el.className = "sat-pass";
      el.innerHTML = `
        <div class="aprs-top">
          <span>${escapeHtml(sat.name)}</span>
          <span>${going ? t("agora, até {time}", { time: formatTime(pass.end) }) : escapeHtml(formatDayTime(pass.start))}</span>
        </div>
        <div class="aprs-path">${t("{from} → {top} → {to} · até {deg}° de altura · {min} min", {
          from: direction(pass.startAzimuth),
          top: direction(pass.peakAzimuth),
          to: direction(pass.endAzimuth),
          deg: Math.round(pass.maxElevation),
          min: Math.max(1, Math.round((pass.end - pass.start) / 60_000)),
        })}<br />${escapeHtml(t(channel.label))} · ${mhz(channel.freqHz)} MHz</div>
      `;
      if (going && follower.current?.sat !== sat) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn btn-ghost btn-xs";
        btn.dataset.follow = sat.id;
        btn.textContent = t("Acompanhar");
        btn.addEventListener("click", () => follow(item));
        el.append(btn);
      }
      list.append(el);
    }
  }

  function renderLive(now = Date.now()) {
    const cur = follower.current;
    live.classList.toggle("hidden", !cur);
    const next = passes.find((p) => p.pass.end > now);
    badge.dataset.sync = String(Boolean(cur));
    badge.textContent = cur
      ? cur.sat.name
      : !next
        ? "—"
        : next.pass.start <= now
          ? t("{name} agora", { name: next.sat.name })
          : t("{name} em {time}", { name: next.sat.name, time: untilText(next.pass.start - now) });
    if (!cur) return;
    const look = lookAt(cur.satrec, cur.place, now);
    $("satLiveText").textContent = t("{name}: {deg}° de altura, a {dir} · {mhz} MHz ({hz} Hz de Doppler) · termina às {time}", {
      name: cur.sat.name,
      deg: Math.round(look.elevation),
      dir: direction(look.azimuth),
      mhz: mhz(cur.freqHz, 4),
      hz: formatNumber(cur.freqHz - cur.channel.freqHz),
      time: formatTime(cur.pass.end),
    });
  }

  function untilText(ms) {
    const min = Math.ceil(ms / 60_000);
    return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
  }

  function render() {
    const place = getReference();
    placeEl.textContent = t("Para: {place}", { place: place.label });
    btnLoad.classList.toggle("hidden", choices.enabled);
    body.classList.toggle("hidden", !choices.enabled);
    if (!choices.enabled) return;
    renderStatus();
    renderList();
    renderLive();
  }

  /** Also called for the blocks of the radio: timers slow down in a page that is not visible. */
  function tick() {
    const now = Date.now();
    if (!choices.enabled || now - tickAt < TICK_MS) return;
    tickAt = now;
    if (!follower.current && now - computedAt > RECOMPUTE_MS) update();
    const going = passes.filter((p) => p.pass.start <= now && p.pass.end > now);
    follower.tick(now, choices.auto ? going : []);
    renderLive(now);
    const list = passes.filter((p) => p.pass.end > now).map((p) => `${p.sat.id}${p.pass.start <= now}`).join();
    if (list !== shown) {
      shown = list;
      renderList();
    }
  }

  btnLoad.addEventListener("click", () => {
    choices.enabled = true;
    save();
    update();
  });
  $("btnSatPlace").addEventListener("click", openReference);
  $("btnSatStop").addEventListener("click", () => follower.stop());
  autoToggle.checked = choices.auto;
  autoToggle.addEventListener("change", () => {
    choices.auto = autoToggle.checked;
    save();
    tick();
  });
  onReferenceChange(() => {
    compute();
    render();
  });
  onLanguageChange(() => {
    renderOptions();
    render();
  });

  renderOptions();
  render();
  if (choices.enabled) update();
  setInterval(tick, 1000);

  return { tick, follower, get passes() { return passes; } };
}
