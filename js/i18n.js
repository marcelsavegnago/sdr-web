// Interface languages. The Portuguese text in the code is the key: t("Parar") looks it up in
// the dictionary of the current language, and falls back to the Portuguese itself.
//
// To add a language: copy js/lang/en.js, translate the values, and register the file in
// LANGUAGES below and in sw.js. tests/i18n.test.mjs lists whatever is missing.
// Nothing here touches the page, so the DSP modules and the unit tests can import it.
import en from "./lang/en.js";
import es from "./lang/es.js";

export const SOURCE_LANGUAGE = "pt-BR";
export const FALLBACK_LANGUAGE = "en"; // for browsers in a language we do not have
export const LANGUAGES = Object.freeze({
  en: { name: "English", dictionary: en },
  es: { name: "Español", dictionary: es },
  "pt-BR": { name: "Português (Brasil)", dictionary: {} },
});

export const LANGUAGE_STORAGE_KEY = "sdr-web-language-v1";

const base = (tag) => String(tag).toLowerCase().split("-")[0];
const listeners = [];
let current = SOURCE_LANGUAGE;
let formatLocale = SOURCE_LANGUAGE;

export const getLanguage = () => current;

/** The first language of the browser that we have, regional variants included. */
export function detectLanguage(preferred = []) {
  for (const tag of preferred) {
    const found = Object.keys(LANGUAGES).find((lang) => base(lang) === base(tag));
    if (found) return found;
  }
  return FALLBACK_LANGUAGE;
}

/** What the user chose by hand; "auto" follows the browser. */
export function loadLanguageChoice(storage) {
  try {
    const saved = storage.getItem(LANGUAGE_STORAGE_KEY);
    if (Object.hasOwn(LANGUAGES, saved)) return saved;
  } catch {
    // Storage blocked
  }
  return "auto";
}

export function saveLanguageChoice(storage, choice) {
  try {
    if (choice === "auto") storage.removeItem(LANGUAGE_STORAGE_KEY);
    else storage.setItem(LANGUAGE_STORAGE_KEY, choice);
  } catch {
    // Storage blocked: the choice lasts until the page is closed
  }
}

/** preferred: the browser's languages, which tell the regional format of dates and numbers. */
export function setLanguage(lang, preferred = []) {
  if (!Object.hasOwn(LANGUAGES, lang)) return;
  current = lang;
  formatLocale = preferred.find((tag) => base(tag) === base(lang)) || lang;
}

/** fn runs after the language changes, to redraw what the page shows. */
export const onLanguageChange = (fn) => listeners.push(fn);
export const notifyLanguageChange = () => listeners.forEach((fn) => fn());

/** Translate a Portuguese text; {name} in it is replaced by params.name. */
export function t(text, params) {
  const { dictionary } = LANGUAGES[current];
  const out = Object.hasOwn(dictionary, text) ? dictionary[text] : text;
  return params ? out.replace(/\{(\w+)\}/g, (all, key) => (key in params ? String(params[key]) : all)) : out;
}

export const formatNumber = (n, minDigits = 0, maxDigits = Math.max(minDigits, 3)) =>
  n.toLocaleString(formatLocale, { minimumFractionDigits: minDigits, maximumFractionDigits: maxDigits });

export const formatTime = (date) => new Date(date).toLocaleTimeString(formatLocale, { hourCycle: "h23" });

/** Day of the week, hour and minute: for what happens in the next days. */
export const formatDayTime = (date) =>
  new Date(date).toLocaleString(formatLocale, { weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

export const formatDateTime = (date) =>
  new Date(date).toLocaleString(formatLocale, { dateStyle: "short", timeStyle: "medium", hourCycle: "h23" });
