// Names of what the DMR identifier found, for the panel and for the event log
import { t } from "./i18n.js";

const SYSTEMS = {
  tier3: "Tier III",
  capacityPlus: "Capacity Plus",
  linkedCapacityPlus: "Linked Capacity Plus",
  connectPlus: "Connect Plus",
  xpt: "XPT",
};

/** Number and type of the network and the maker, or "" when the signal tells none of them. */
export function dmrNetworkNames({ network, system, maker }) {
  const number =
    network && (network.site === null ? t("Rede {net}", { net: network.net }) : t("Rede {net}, local {site}", { net: network.net, site: network.site }));
  return [number, SYSTEMS[system], maker].filter(Boolean).join(" · ");
}
