// Watched channels: list, recording and listening
import { onLanguageChange, t } from "./i18n.js";
import { $ } from "./dom.js";
import { CHANNEL_MODES, ChannelMixer, MAX_CHANNELS, sanitizeChannels } from "./channels.js";
import { state } from "./state.js";
import { WavRecorder } from "./wav.js";

const MIN_EVENT_SEC = 0.6; // shorter openings are noise, and are not recorded either

const DIGITAL_FOUND_SEC = 2; // by then, a digital transmission was already recognized

export function createChannelsPanel({ audioRate, getTunedFreqHz, recordingSource, onChange, onRecording, onTransmission, tuneTo, showError }) {
  const list = $("watchList");
  const btnAdd = $("btnWatchAdd");
  const recordToggle = $("watchRecordToggle");
  const mixer = new ChannelMixer();
  const live = new Map(); // freqHz -> { recorder, row, openSec, startedAt, peakSnrDb }
  const mhz = (hz) => (hz / 1e6).toFixed(3);

  function endTransmission(channel, rx) {
    if (rx.openSec >= MIN_EVENT_SEC) {
      onTransmission({ channel, startedAt: rx.startedAt, durationSec: rx.openSec, peakSnrDb: rx.peakSnrDb, digital: rx.digital });
    }
    rx.openSec = 0;
    rx.digital = null;
  }

  function setStatus(rx, text, open) {
    if (rx.status.textContent !== text) rx.status.textContent = text;
    rx.row.dataset.open = open ? "true" : "false";
  }

  function createRow(channel) {
    const row = document.createElement("div");
    row.className = "watch-item";
    const tune = document.createElement("button");
    tune.type = "button";
    tune.className = "watch-main";
    tune.title = t("Sintonizar este canal");
    const name = document.createElement("span");
    name.textContent = channel.name || `${mhz(channel.freqHz)} MHz`;
    const status = document.createElement("span");
    status.className = "watch-status";
    tune.append(name, status);
    tune.addEventListener("click", () => tuneTo(channel.freqHz, channel.mode, channel.bandwidthHz));
    const listen = document.createElement("button");
    listen.type = "button";
    listen.className = "mem-scan-btn";
    listen.textContent = t("OUVIR");
    listen.title = t("Ouvir junto com o canal sintonizado");
    const syncListen = () => {
      listen.classList.toggle("active", channel.listen);
      listen.setAttribute("aria-pressed", String(channel.listen));
    };
    syncListen();
    listen.addEventListener("click", () => {
      channel.listen = !channel.listen;
      syncListen();
      onChange();
    });
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "btn btn-ghost btn-xs";
    remove.textContent = "×";
    remove.title = t("Deixar de vigiar");
    remove.setAttribute("aria-label", t("Deixar de vigiar {mhz} MHz", { mhz: mhz(channel.freqHz) }));
    remove.addEventListener("click", () => {
      state.watch = state.watch.filter((c) => c !== channel);
      sync();
      onChange();
    });
    row.append(tune, listen, remove);
    return { row, status };
  }

  /** Bring receivers and rows in line with state.watch. */
  function sync() {
    for (const [freqHz, rx] of live) {
      if (state.watch.includes(rx.channel)) continue;
      rx.recorder.stop();
      endTransmission(rx.channel, rx);
      rx.row.remove();
      live.delete(freqHz);
    }
    for (const channel of state.watch) {
      if (live.has(channel.freqHz)) continue;
      const recorder = new WavRecorder(audioRate, onRecording);
      const rx = { channel, recorder, ...createRow(channel), openSec: 0, startedAt: 0, peakSnrDb: 0, digital: null };
      setStatus(rx, t("sem recepção"), false);
      live.set(channel.freqHz, rx);
      list.append(rx.row);
    }
    $("watchEmpty").classList.toggle("hidden", state.watch.length > 0);
    $("watchCount").textContent = `${state.watch.length}/${MAX_CHANNELS}`;
    recordToggle.checked = state.watchRecord;
    for (const { recorder } of live.values()) recorder.autoSquelch = state.watchRecord;
  }

  /** Results of one block, from the DSP. */
  function handle(results) {
    for (const r of results) {
      const rx = live.get(r.freqHz);
      if (!rx) continue; // removed while the block was being processed
      const { channel, recorder } = rx;
      const receiving = `${t("recebendo · {db} dB", { db: r.snrDb.toFixed(0) })}${r.digital ? ` · ${r.digital}` : ""}`;
      setStatus(rx, !r.inBand ? t("fora da faixa recebida") : r.open ? receiving : t("em silêncio"), r.open);
      // Digital noise is not worth a file; a longer recording has something else before it
      if (r.digital && recorder.durationSec < DIGITAL_FOUND_SEC) recorder.discard();
      recorder.push(r.audio || new Float32Array(0), r.open && !r.digital, {
        freqHz: channel.freqHz,
        mode: channel.mode,
        bandwidthHz: channel.bandwidthHz,
        source: recordingSource(),
        peakSnrDb: r.snrDb,
      });
      if (r.open) {
        if (!rx.openSec) {
          rx.startedAt = Date.now();
          rx.peakSnrDb = 0;
        }
        rx.openSec += r.audio.length / audioRate;
        rx.digital = r.digital;
        rx.peakSnrDb = Math.max(rx.peakSnrDb, r.snrDb);
        // The tuned channel is already being heard
        if (channel.listen && channel.freqHz !== getTunedFreqHz()) mixer.add(channel.freqHz, r.audio);
      } else if (rx.openSec) {
        endTransmission(channel, rx);
      }
    }
  }

  /** Reception ended: finish what was open. */
  function end() {
    for (const rx of live.values()) {
      rx.recorder.stop();
      endTransmission(rx.channel, rx);
      setStatus(rx, t("sem recepção"), false);
    }
  }

  btnAdd.addEventListener("click", () => {
    const freqHz = getTunedFreqHz();
    if (!CHANNEL_MODES.includes(state.mode)) return showError(t("Dá para vigiar canais em NFM e AM. Mude o modo e tente de novo."));
    if (state.watch.some((c) => c.freqHz === freqHz)) return showError(t("{mhz} MHz já está sendo vigiado.", { mhz: mhz(freqHz) }));
    if (state.watch.length >= MAX_CHANNELS) return showError(t("O limite é de {max} canais vigiados. Remova um para adicionar outro.", { max: MAX_CHANNELS }));
    state.watch = [...state.watch, ...sanitizeChannels([{ freqHz, mode: state.mode, bandwidthHz: state.bandwidthHz }])];
    sync();
    onChange();
  });
  recordToggle.addEventListener("change", () => {
    state.watchRecord = recordToggle.checked;
    if (!state.watchRecord) for (const { recorder } of live.values()) recorder.stop();
    sync();
    onChange();
  });

  onLanguageChange(() => {
    for (const rx of live.values()) {
      const old = rx.row;
      Object.assign(rx, createRow(rx.channel));
      setStatus(rx, t("sem recepção"), false); // the next block tells the current state
      old.replaceWith(rx.row);
    }
  });

  return { sync, handle, end, mix: (left, right) => mixer.mix(left, right) };
}
