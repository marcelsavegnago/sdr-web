// Language of the page: translates the static text of index.html and runs the language selector.
// Loaded before app.js, so that the page does not wait for the other modules to be readable.
import {
  LANGUAGES, SOURCE_LANGUAGE, detectLanguage, getLanguage, loadLanguageChoice, notifyLanguageChange, saveLanguageChoice, setLanguage, t,
} from "./i18n.js";

const ATTRIBUTES = ["title", "aria-label", "placeholder", "href"];
const texts = []; // { get, set, source, shown }

function storage() {
  try {
    return globalThis.localStorage;
  } catch {
    return null; // blocked by the browser
  }
}

/** Remember the Portuguese text of the page, before any other module changes it. */
function collect() {
  const add = (source, get, set) => {
    if (/\p{L}/u.test(source)) texts.push({ source, get, set, shown: get() });
  };
  const walker = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  for (let node = walker.currentNode; node; node = walker.nextNode()) {
    if (node.nodeType === Node.TEXT_NODE) {
      if (node.parentElement.closest("script, style")) continue;
      const text = node;
      const [, before, source, after] = /^(\s*)([^]*?)(\s*)$/.exec(text.data);
      add(source, () => text.data, (value) => (text.data = before + value + after));
    } else {
      const el = node;
      for (const name of ATTRIBUTES) {
        if (el.hasAttribute(name)) add(el.getAttribute(name), () => el.getAttribute(name), (value) => el.setAttribute(name, value));
      }
    }
  }
}

function translatePage() {
  document.documentElement.lang = getLanguage();
  for (const text of texts) {
    if (text.get() !== text.shown) continue; // the app wrote something else there
    text.set(t(text.source));
    text.shown = text.get();
  }
}

function apply(choice) {
  const preferred = navigator.languages || [navigator.language];
  setLanguage(choice === "auto" ? detectLanguage(preferred) : choice, preferred);
}

collect();
const choice = loadLanguageChoice(storage());
apply(choice);
if (getLanguage() !== SOURCE_LANGUAGE) translatePage();

const select = document.getElementById("languageSelect");
for (const [lang, { name }] of Object.entries(LANGUAGES)) {
  const option = new Option(name, lang);
  option.lang = lang;
  select.append(option);
}
select.value = choice;
select.addEventListener("change", () => {
  saveLanguageChoice(storage(), select.value);
  apply(select.value);
  translatePage();
  notifyLanguageChange(); // each panel redraws what it wrote
});
