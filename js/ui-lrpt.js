// Meteor-M card: assembles the strips into an image, in color or one channel at a time
import { formatNumber, onLanguageChange, t } from "./i18n.js";
import { $, triggerDownload } from "./dom.js";
import { LRPT_FIRST_APID, LRPT_FREQ_HZ, LRPT_LINE_WIDTH as WIDTH, LRPT_STRIP_HEIGHT, LRPT_STRIP_WIDTH } from "./lrpt.js";
import { createGallery } from "./ui-gallery.js";

const GROW_LINES = 160;
const MAX_LINES = 6000; // the longest pass has about 5000
const MIN_KEPT_LINES = 40; // less than this is a false start
const MAX_KEPT_IMAGES = 30;
const QUIET_MS = 60_000; // without a strip: the pass is over
const DARK = 24; // average of a visible channel at night

const COLORS = { 221: [65, 65, 64], 321: [66, 65, 64] }; // red, green and blue
const NAMES = {
  64: () => t("Canal 1 (luz visível)"),
  65: () => t("Canal 2 (infravermelho próximo)"),
  66: () => t("Canal 3 (infravermelho de 1,7 µm)"),
  67: () => t("Canal 4 (térmico de 3,8 µm)"),
  68: () => t("Canal 5 (térmico de 11 µm)"),
  69: () => t("Canal 6 (térmico de 12 µm)"),
};

export function createLrptPanel({ context, setMode, setBandwidth, resetDecoders, tuneToFrequency }) {
  const canvas = $("lrptCanvas");
  const ctx = canvas.getContext("2d");
  const viewSelect = $("lrptView");
  const gallery = createGallery({ container: $("lrptGallery"), dbName: "sdr-web-lrpt", prefix: "meteor", max: MAX_KEPT_IMAGES, describe: (time) => t("Imagem do Meteor-M de {time}", { time }) });

  let channels = new Map(); // apid -> { pixels, seen: histogram of what was received, tones }
  let image = null; // number of the image that the decoder is sending
  let top = 0; // its line at the top of the canvas
  let lines = 0;
  let room = 0; // lines that fit in the buffers
  let pending = false; // there is something that was not kept yet
  let strippedAt = 0;
  let received = 0;
  let status = null;
  let shownStatus = "";

  function reset() {
    channels = new Map();
    image = null;
    lines = 0;
    room = GROW_LINES;
    pending = false;
    shownStatus = "";
    renderViews();
    redraw();
    renderStatus();
  }

  /** The apids shown as red, green and blue. */
  function shown() {
    const view = viewSelect.value;
    if (COLORS[view]) return COLORS[view];
    if (view !== "auto") return [Number(view), Number(view), Number(view)];
    if (COLORS[221].every((apid) => channels.has(apid)) && averageOf(64) > DARK) return COLORS[221];
    const thermal = [...channels.keys()].filter((apid) => apid >= 67);
    const only = (averageOf(64) > DARK ? 64 : thermal[0]) ?? [...channels.keys()][0] ?? 64;
    return [only, only, only];
  }

  function averageOf(apid) {
    const seen = channels.get(apid)?.seen;
    if (!seen) return 0;
    let sum = 0;
    let count = 0;
    seen.forEach((n, value) => {
      sum += n * value;
      count += n;
    });
    return count ? sum / count : 0;
  }

  /** Output for each of the 256 values: with contrast, from the darkest 1% to the brightest 1%. */
  function tonesOf(apid) {
    const seen = channels.get(apid)?.seen;
    let low = 0;
    let high = 255;
    if ($("lrptContrast").checked && seen) {
      const total = seen.reduce((a, b) => a + b, 0);
      let sum = 0;
      for (low = 0; low < 255 && (sum += seen[low]) < total * 0.01; low++);
      sum = 0;
      for (high = 255; high > 0 && (sum += seen[high]) < total * 0.01; high--);
      if (high - low < 16) high = Math.min(255, low + 16); // nothing to see: do not amplify noise
    }
    const invert = $("lrptInvert").checked;
    return Uint8Array.from({ length: 256 }, (_, v) => {
      const out = Math.max(0, Math.min(255, Math.round(((v - low) * 255) / (high - low || 1))));
      return invert ? 255 - out : out;
    });
  }

  function paint(x, y, width, height, rgb) {
    const data = ctx.createImageData(width, height);
    rgb.forEach((apid, c) => {
      const channel = channels.get(apid);
      for (let i = 0, row = 0; row < height; row++) {
        for (let col = 0; col < width; col++, i += 4) {
          // 0: not received
          const v = channel ? channel.pixels[(y + row) * WIDTH + x + col] : 0;
          data.data[i + c] = v ? channel.tones[v] : 0;
          data.data[i + 3] = 255;
        }
      }
    });
    ctx.putImageData(data, x, y);
  }

  let drawn = "";
  function redraw() {
    const rgb = shown();
    drawn = rgb.join();
    for (const [apid, channel] of channels) channel.tones = tonesOf(apid);
    canvas.width = WIDTH;
    canvas.height = room;
    if (lines) paint(0, 0, WIDTH, Math.min(room, lines), rgb);
    ctx.fillStyle = "#060911";
    ctx.fillRect(0, lines, WIDTH, room - lines);
  }

  function grow(height) {
    if (height <= room) return false;
    room = Math.ceil(height / GROW_LINES) * GROW_LINES;
    for (const channel of channels.values()) {
      const pixels = new Uint8Array(WIDTH * room);
      pixels.set(channel.pixels);
      channel.pixels = pixels;
    }
    return true;
  }

  function draw(strips) {
    let again = false;
    for (const strip of strips) {
      if (strip.image !== image || strip.y - top + LRPT_STRIP_HEIGHT > MAX_LINES) {
        keep();
        reset();
        image = strip.image;
        top = strip.y;
      }
      const y = strip.y - top;
      if (y < 0) continue;
      again = grow(y + LRPT_STRIP_HEIGHT) || again;
      let channel = channels.get(strip.apid);
      if (!channel) {
        channel = { pixels: new Uint8Array(WIDTH * room), seen: new Uint32Array(256), tones: null };
        channels.set(strip.apid, channel);
        renderViews();
        again = true;
      }
      for (let row = 0; row < LRPT_STRIP_HEIGHT; row++) {
        for (let col = 0; col < LRPT_STRIP_WIDTH; col++) {
          const v = Math.max(1, strip.pixels[row * LRPT_STRIP_WIDTH + col]);
          channel.pixels[(y + row) * WIDTH + strip.x + col] = v;
          channel.seen[v]++;
        }
      }
      lines = Math.max(lines, y + LRPT_STRIP_HEIGHT);
      pending = true;
    }
    strippedAt = Date.now();
    const rgb = shown();
    if (again || rgb.join() !== drawn) redraw();
    else for (const { apid, x, y } of strips) if (rgb.includes(apid) && y >= top) paint(x, y - top, LRPT_STRIP_WIDTH, LRPT_STRIP_HEIGHT, rgb);
    renderStatus();
  }

  /** The image without the empty end, turned if asked. */
  function finished() {
    redraw(); // with the contrast of the whole image
    const out = document.createElement("canvas");
    out.width = WIDTH;
    out.height = Math.max(1, lines);
    const to = out.getContext("2d");
    if ($("lrptRotate").checked) {
      to.translate(out.width, out.height);
      to.rotate(Math.PI);
    }
    to.drawImage(canvas, 0, 0);
    return out;
  }

  function keep() {
    if (!pending) return;
    pending = false;
    if (lines < MIN_KEPT_LINES) return;
    received++;
    gallery.add(finished(), { ...context(), freqHz: LRPT_FREQ_HZ });
  }

  /** Images kept since the last call. */
  function countImages() {
    const n = received;
    received = 0;
    return n;
  }

  function renderViews() {
    const chosen = viewSelect.value || "auto";
    const options = [["auto", t("Automática")]];
    for (const [id, apids] of Object.entries(COLORS)) if (apids.every((a) => channels.has(a))) options.push([id, t("Cores ({id})", { id })]);
    for (const apid of [...channels.keys()].sort()) options.push([String(apid), NAMES[apid]()]);
    if (!options.some(([id]) => id === chosen)) options.push([chosen, COLORS[chosen] ? t("Cores ({id})", { id: chosen }) : NAMES[chosen]()]);
    viewSelect.replaceChildren(...options.map(([value, text]) => new Option(text, value)));
    viewSelect.value = chosen;
  }

  function renderStatus() {
    const badge = $("lrptBadge");
    badge.textContent = status?.synced ? t("RECEBENDO") : status?.signal ? t("SINAL FRACO") : status?.active ? t("ESCUTANDO") : t("SEM SINAL");
    badge.dataset.sync = String(Boolean(status?.synced));
    const numbers = [...channels.keys()].sort().map((apid) => apid - LRPT_FIRST_APID + 1);
    $("lrptInfo").textContent = [
      t("{n} linhas", { n: formatNumber(lines) }),
      numbers.length && t("canais {list}", { list: numbers.join(", ") }),
      status?.frames + status?.lost > 0 && t("{n} quadros, {lost} perdidos", { n: formatNumber(status.frames), lost: formatNumber(status.lost) }),
    ]
      .filter(Boolean)
      .join(" · ");
  }

  function updateStatus(next) {
    status = next;
    if (pending && Date.now() - strippedAt > QUIET_MS) keep();
    const { active, signal, synced, frames, lost } = next;
    const key = [active, signal, synced, frames, lost].join();
    if (key === shownStatus) return;
    shownStatus = key;
    renderStatus();
  }

  viewSelect.addEventListener("change", redraw);
  $("lrptContrast").addEventListener("change", redraw);
  $("lrptInvert").addEventListener("change", redraw);
  $("lrptRotate").addEventListener("change", (e) => $("lrptWrap").classList.toggle("img-turned", e.target.checked));
  $("btnLrptClear").addEventListener("click", () => resetDecoders("lrpt"));
  $("btnLrptDownload").addEventListener("click", () => {
    finished().toBlob((blob) => blob && triggerDownload(`sdr-web-meteor-${Date.now()}.png`, blob, "image/png"));
  });
  $("btnQuickLrpt").addEventListener("click", async () => {
    setMode("NFM");
    setBandwidth(38_000);
    await tuneToFrequency(LRPT_FREQ_HZ);
  });
  onLanguageChange(() => {
    renderViews();
    renderStatus();
  });

  return {
    draw,
    keep,
    countImages,
    updateStatus,
    clear() {
      keep();
      reset();
    },
  };
}
