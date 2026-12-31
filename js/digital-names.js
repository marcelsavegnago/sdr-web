// Names of what the digital radio identifiers found, for the panels, the event log and the export
import { t } from "./i18n.js";

const hex = (value, digits) => value.toString(16).toUpperCase().padStart(digits, "0");

const CIPHERS = {
  arc4: "ARC4", des: "DES", desxl: "DES-XL", "3des": "3DES", aes: "AES", aes128: "AES-128", aes256: "AES-256",
  scramble: () => t("embaralhamento simples"),
};
const DATA_KINDS = {
  text: () => t("mensagens de texto"),
  short: () => t("mensagens curtas"),
  lrrp: () => t("pedidos e respostas de localização (LRRP)"),
  location: () => t("localização (GPS)"),
  registration: () => t("registro de rádios (ARS)"),
  status: () => t("avisos curtos"),
  encrypted: () => t("cifrados"),
  other: () => t("outros ou não identificados"),
};

function encryptionText(encryption) {
  if (!encryption) return "";
  const name = CIPHERS[encryption];
  return name ? t("cifrada, {cipher}", { cipher: typeof name === "function" ? name() : name }) : t("cifrada, tipo não informado");
}

/** What is known of a call: group or individual, emergency and encryption. */
export const callText = ({ call, emergency, encryption }) =>
  [call === "group" ? t("em grupo") : call === "individual" ? t("individual") : "", emergency ? t("emergência") : "", encryptionText(encryption)]
    .filter(Boolean)
    .join(", ");

export function activityText(radio) {
  if (radio.activity === "voice") {
    const kind = callText(radio);
    return kind ? t("alguém falando ({kind})", { kind }) : t("alguém falando");
  }
  return { idle: t("livre"), data: t("dados"), control: t("controle da rede") }[radio.activity];
}

/** counts: { kind: packets } */
export const dataText = (counts) => Object.entries(counts ?? {}).map(([kind, count]) => `${DATA_KINDS[kind]()}: ${count}`).join(" · ");

/** The systems that carry one conversation at a time. The values are of the status of their decoder. */
export const SYSTEMS = {
  p25: {
    name: "P25",
    code: (d) => hex(d.code, 3),
    codeText: (d) => `NAC ${hex(d.code, 3)}`,
    /** Without the first part, which only some messages bring, just the number of the system. */
    network: ({ network }) => (!network || network.system === null ? "" : `${network.wacn === null ? "" : `${hex(network.wacn, 5)}.`}${hex(network.system, 3)}`),
    site: ({ network }) => (!network || network.site === null ? "" : `${network.rfss}-${network.site}`),
  },
  nxdn: {
    name: "NXDN",
    code: (d) => String(d.code),
    codeText: (d) => `RAN ${d.code}`,
    network: ({ network }) => (network ? String(network.system) : ""),
    site: ({ network }) => (network ? String(network.site) : ""),
  },
};

/** Number of the network and of the site, or "" when the signal tells neither. */
export function digitalNetworkNames(system, status) {
  const net = SYSTEMS[system].network(status);
  const site = SYSTEMS[system].site(status);
  return net && site ? t("Rede {net}, local {site}", { net, site }) : net ? t("Rede {net}", { net }) : "";
}
