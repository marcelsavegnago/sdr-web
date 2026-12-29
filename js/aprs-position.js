// APRS position reports: uncompressed, compressed (Base-91) and Mic-E (APRS 1.0.1, chapters 8-10)

// Display text without control characters
const clean = (s) => s.replace(/[^\x20-\x7e]/g, " ").trim();

function result(lat, lon, symbol, comment, extra = {}) {
  if (!(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) return null;
  return {
    lat: Number(lat.toFixed(6)),
    lon: Number(lon.toFixed(6)),
    symbol,
    comment: clean(comment),
    ...extra,
  };
}

// !DDMM.mmN/DDDMM.mmW, with an optional 7-character timestamp
function parseUncompressed(body) {
  const m = body.match(/^(\d{2})(\d{2}\.\d{2})([NS])(.)(\d{3})(\d{2}\.\d{2})([EW])(.)(.*)$/s);
  if (!m) return null;
  const latMin = parseFloat(m[2]);
  const lonMin = parseFloat(m[6]);
  if (latMin >= 60 || lonMin >= 60) return null;
  const lat = (Number(m[1]) + latMin / 60) * (m[3] === "S" ? -1 : 1);
  const lon = (Number(m[5]) + lonMin / 60) * (m[7] === "W" ? -1 : 1);
  return result(lat, lon, m[4] + m[8], m[9]);
}

// Symbol table, 4 + 4 Base-91 characters, symbol code, 2 course/speed characters and type
function parseCompressed(body) {
  const m = body.match(/^([/\\A-Za-j])([!-{]{4})([!-{]{4})([!-~])([ -~]{2})([!-~])(.*)$/s);
  if (!m) return null;
  const base91 = (s) => [...s].reduce((v, c) => v * 91 + (c.charCodeAt(0) - 33), 0);
  const lat = 90 - base91(m[2]) / 380926;
  const lon = -180 + base91(m[3]) / 190463;
  // Overlay digits 0-9 travel as a-j so that the format stays recognizable
  const table = /[a-j]/.test(m[1]) ? String(m[1].charCodeAt(0) - 97) : m[1];
  return result(lat, lon, table + m[4], m[7]);
}

// Mic-E: latitude and hemispheres are in the destination address, the rest in the payload
function parseMicE(info, destination) {
  const dst = String(destination || "").split("-")[0];
  if (!/^[0-9A-LP-Z]{3}[0-9LP-Z]{3}$/.test(dst) || info.length < 9) return null;

  const digits = [...dst].map((c) => {
    if (c >= "0" && c <= "9") return Number(c);
    if (c === "K" || c === "L" || c === "Z") return 0; // blank: position ambiguity
    return (c.charCodeAt(0) - (c >= "P" ? 80 : 65)) % 10;
  });
  const latMin = digits[2] * 10 + digits[3] + (digits[4] * 10 + digits[5]) / 100;
  if (latMin >= 60) return null;
  const high = (i) => dst[i] >= "P";
  const lat = (digits[0] * 10 + digits[1] + latMin / 60) * (high(3) ? 1 : -1);

  const code = (i) => info.charCodeAt(i) - 28;
  for (let i = 1; i <= 6; i++) if (code(i) < 0 || code(i) > 99) return null;
  let lonDeg = code(1) + (high(4) ? 100 : 0);
  if (lonDeg >= 180 && lonDeg <= 189) lonDeg -= 80;
  else if (lonDeg >= 190 && lonDeg <= 199) lonDeg -= 190;
  const lonMin = (code(2) >= 60 ? code(2) - 60 : code(2)) + code(3) / 100;
  if (lonMin >= 60) return null;
  const lon = (lonDeg + lonMin / 60) * (high(5) ? -1 : 1);

  let speedKt = code(4) * 10 + Math.floor(code(5) / 10);
  if (speedKt >= 800) speedKt -= 800;
  let courseDeg = (code(5) % 10) * 100 + code(6);
  if (courseDeg >= 400) courseDeg -= 400;

  return result(lat, lon, info[8] + info[7], info.slice(9), { speedKt, courseDeg });
}

/**
 * Position of an APRS packet, or null. `info` must keep its raw characters
 * (Mic-E uses control codes); `destination` is only needed for Mic-E.
 */
export function parseAprsPosition(info, destination = "") {
  if (!info || typeof info !== "string") return null;
  const type = info[0];
  if (type === "`" || type === "'" || type === "\x1c" || type === "\x1d") {
    return parseMicE(info, destination);
  }
  if (!"!=/@".includes(type)) return null;
  let body = info.slice(1);
  if (type === "/" || type === "@") body = body.replace(/^\d{6}[zh/]/, "");
  return parseUncompressed(body) || parseCompressed(body);
}
