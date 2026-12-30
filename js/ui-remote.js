// Remote access: sharing this radio with one visitor, and listening to someone else's radio
import { onLanguageChange, t } from "./i18n.js";
import { $ } from "./dom.js";
import { RemoteLink } from "./remote-link.js";
import {
  changedSettings, decodeCode, hasInvite, inviteLink, packLive, parseCommand, parseState, unpackLive,
} from "./remote-protocol.js";

const LIVE_MS = 100;

/**
 * audioPlayer: capture() for the owner, playStream() for the visitor.
 * getSettings(): the settings a visitor can see and change. applyCommand(cmd): applies them here.
 * getRadio(): what else the visitor needs to know about the radio.
 * visitor: { enter(close), leave(), showState(state), showLive(live) } turn the app into a remote screen.
 */
export function createRemotePanel({ audioPlayer, getSettings, getRadio, applyCommand, visitor, showError, hideError, logEvent }) {
  const dialog = $("remoteDialog");
  const hostView = $("remoteHostView");
  const visitorView = $("remoteVisitorView");
  const status = $("remoteStatus");
  const inviteBox = $("remoteInvite");
  const answerIn = $("remoteAnswerIn");
  const inviteIn = $("remoteInviteIn");
  const answerBox = $("remoteAnswer");
  const controlToggle = $("remoteControlToggle");
  const wanToggle = $("remoteWanToggle");
  const banner = $("remoteBanner");
  const supported = typeof RTCPeerConnection === "function" && typeof CompressionStream === "function";

  const setStatus = (text) => (status.textContent = text);

  // ---- Owner ----

  let host = null; // { link, audio, ack, sent, liveAt, pending, applying }

  function syncHost() {
    if (!host?.link.open) return;
    const msg = { type: "state", ack: host.ack, set: getSettings(), ...getRadio(), canControl: controlToggle.checked };
    const text = JSON.stringify(msg);
    if (text === host.sent) return;
    host.sent = text;
    host.link.send(msg);
  }

  /** After each processed block. */
  function onBlock(spectrumDb, metrics) {
    if (!host?.link.open) return;
    const now = performance.now();
    if (now - host.liveAt < LIVE_MS) return;
    host.liveAt = now;
    syncHost();
    const { centerFreqHz, sampleRate } = getRadio();
    if (host.link.liveReady) host.link.sendLive(packLive(spectrumDb, { centerFreqHz, sampleRate, metrics }));
  }

  /** Commands that arrive while the radio is still being tuned are joined: only the latest values matter. */
  async function onCommand(text) {
    const session = host;
    const cmd = parseCommand(text);
    if (!cmd || !session) return;
    session.pending = { ...cmd, set: { ...session.pending?.set, ...cmd.set } };
    if (session.applying) return;
    session.applying = true;
    while (session.pending && host === session) {
      const next = session.pending;
      session.pending = null;
      if (controlToggle.checked) await applyCommand(next).catch((err) => showError(err.message));
      session.ack = next.seq;
      syncHost();
    }
    session.applying = false;
  }

  async function startHost() {
    stopHost();
    const session = (host = { link: null, audio: null, ack: 0, sent: "", liveAt: 0, pending: null, applying: false });
    session.link = new RemoteLink({
      wan: wanToggle.checked,
      onOpen: () => {
        logEvent(t("Acesso remoto: visitante conectado"));
        renderHost();
        setStatus("");
        syncHost();
        dialog.close();
      },
      onEnd: (reason) => {
        session.audio?.release();
        if (host === session) host = null;
        if (reason === "ended") logEvent(t("Acesso remoto: visitante desconectado"));
        if (session.link.open) controlToggle.checked = false; // the next visitor starts by only listening
        renderHost();
        if (reason === "failed" && !session.link.wan) setStatus(t("Não foi possível conectar. Se os aparelhos estão em redes diferentes, marque a opção acima e crie outro convite."));
        else if (reason === "failed") setStatus(t("Não foi possível conectar. A rede de um dos lados pode bloquear a conexão direta. Crie outro convite para tentar de novo."));
      },
      onMessage: onCommand,
    });
    renderHost();
    setStatus(t("Preparando…"));
    try {
      await audioPlayer.start();
      session.audio = audioPlayer.capture();
      const code = await session.link.invite(session.audio.stream);
      if (host !== session) return session.audio.release();
      inviteBox.value = inviteLink(location.href, code);
      setStatus("");
      renderHost();
    } catch (err) {
      session.link.close();
      setStatus(t("Erro ao preparar o acesso remoto: {error}", { error: err.message }));
    }
  }

  function stopHost() {
    if (!host) return;
    if (host.link.open) logEvent(t("Acesso remoto encerrado pelo dono"));
    host.link.close();
  }

  function renderHost() {
    const connected = Boolean(host?.link.open);
    if (!host) inviteBox.value = answerIn.value = "";
    $("btnRemoteInvite").classList.toggle("hidden", Boolean(host));
    wanToggle.disabled = Boolean(host); // part of the invitation
    $("remoteExchange").classList.toggle("hidden", !host || connected || !inviteBox.value);
    $("btnRemoteStop").classList.toggle("hidden", !host);
    $("btnRemoteStop").textContent = connected ? t("Encerrar acesso") : t("Cancelar convite");
    banner.classList.toggle("hidden", !connected);
    $("remoteBannerText").textContent = controlToggle.checked
      ? t("Alguém está ouvindo e pode controlar este rádio à distância.")
      : t("Alguém está ouvindo este rádio à distância.");
    $("remoteState").textContent = connected ? t("Em uso") : host ? t("Convite aberto") : t("Desligado");
  }

  async function acceptAnswer() {
    const session = host;
    if (!session) return;
    setStatus(t("Conectando…"));
    const ok = await session.link.accept(answerIn.value).catch(() => false);
    if (!ok && host === session) setStatus(t("Esta não é a resposta ao convite atual. Confira se copiou o código inteiro."));
  }

  // ---- Visitor ----

  let visit = null; // { link, stopAudio, base, state, seq, applying }

  function applyState(session, state) {
    session.applying = true;
    visitor.showState(state);
    session.applying = false;
    if (state.canControl && session.state && !session.state.canControl) hideError(); // the "listen only" notice
    session.state = state;
    session.base = getSettings();
  }

  /** The visitor changed something on the screen: ask the owner's radio for it. */
  function push(keepOffset = true) {
    const session = visit;
    if (!session?.state || session.applying) return;
    const now = getSettings();
    const set = changedSettings(session.base, now);
    if (!set) return;
    if (!session.state.canControl) {
      applyState(session, session.state);
      showError(t("O dono do rádio só permitiu ouvir."));
      return;
    }
    session.base = now;
    session.link.send({ type: "set", seq: ++session.seq, set, keepOffset });
  }

  async function join() {
    stopVisit();
    const offer = await decodeCode(inviteIn.value, "offer");
    if (!offer) return setStatus(t("Convite inválido. Confira se copiou o link inteiro."));
    if (!offer.compatible) return setStatus(t("Os dois lados usam versões diferentes do SDR Web. Recarregue a página nos dois."));
    let stream = null;
    const session = (visit = { link: null, stopAudio: null, base: {}, state: null, seq: 0, applying: false });
    session.link = new RemoteLink({
      wan: offer.wan,
      onOpen: async () => {
        stopHost();
        hideError();
        await visitor.enter(() => session.link.close());
        if (session.link.ended) return;
        session.stopAudio = stream && audioPlayer.playStream(stream);
        session.ready = true;
        if (session.early) applyState(session, session.early);
        dialog.close();
      },
      onEnd: (reason) => {
        session.stopAudio?.();
        if (visit === session) visit = null;
        renderVisitor();
        if (!session.link.open) return;
        visitor.leave();
        if (reason === "ended") showError(t("A conexão com o rádio remoto terminou. Para voltar, peça outro convite ao dono."));
      },
      onMessage: (text) => {
        const state = parseState(text);
        if (!state || state.ack < session.seq) return; // older than what was just asked
        if (session.ready) applyState(session, state);
        else session.early = state;
      },
      onLive: (buffer) => {
        const live = session.state && unpackLive(buffer);
        const { centerFreqHz, sampleRate } = session.state || {};
        if (live && live.centerFreqHz === centerFreqHz && live.sampleRate === sampleRate) visitor.showLive(live);
      },
    });
    renderVisitor();
    setStatus(t("Preparando…"));
    try {
      await audioPlayer.start(); // now, while the click allows sound
      const code = await session.link.join(offer, (s) => (stream = s));
      if (visit !== session) return;
      answerBox.value = code;
      renderVisitor();
      setStatus(t("Aguardando o dono colar a sua resposta…"));
    } catch {
      session.link.close();
      setStatus(t("Convite inválido. Confira se copiou o link inteiro."));
    }
  }

  /** Before accepting, tell when the invitation makes this browser ask an outside server. */
  async function showInviteNote() {
    const text = inviteIn.value;
    const offer = await decodeCode(text, "offer");
    if (text === inviteIn.value) $("remoteWanNote").classList.toggle("hidden", !offer?.wan);
  }

  function stopVisit() {
    visit?.link.close();
  }

  function renderVisitor() {
    if (!visit) answerBox.value = "";
    $("remoteAnswerWrap").classList.toggle("hidden", !answerBox.value);
    $("btnRemoteJoin").classList.toggle("hidden", Boolean(visit));
    inviteIn.readOnly = Boolean(visit);
  }

  // ---- Window ----

  function open(asHost) {
    hostView.classList.toggle("hidden", !asHost);
    visitorView.classList.toggle("hidden", asHost);
    $("remoteTitle").textContent = asHost ? t("Compartilhar este rádio") : t("Ouvir um rádio à distância");
    setStatus(supported ? "" : t("Este navegador não tem os recursos do acesso remoto. Use uma versão atual do Chrome, Edge, Firefox ou Safari."));
    $("btnRemoteInvite").disabled = $("btnRemoteJoin").disabled = !supported;
    renderHost();
    renderVisitor();
    showInviteNote();
    if (!dialog.open) dialog.showModal();
  }

  async function copy(box, button) {
    box.select();
    try {
      await navigator.clipboard.writeText(box.value);
    } catch {
      return setStatus(t("Não foi possível copiar sozinho. O texto está selecionado: copie com Ctrl+C."));
    }
    button.textContent = t("Copiado");
    setTimeout(() => (button.textContent = t("Copiar")), 2000);
  }

  /** The invitation leaves the address bar at once: it is only good for one connection. */
  function openFromAddress() {
    if (!hasInvite(location.hash)) return;
    inviteIn.value = location.href;
    history.replaceState(null, "", location.pathname + location.search);
    open(false);
  }

  $("btnRemoteShare").addEventListener("click", () => open(true));
  $("btnRemoteListen").addEventListener("click", () => {
    inviteIn.value = "";
    open(false);
  });
  $("btnRemoteInvite").addEventListener("click", startHost);
  inviteIn.addEventListener("input", showInviteNote);
  $("btnRemoteAccept").addEventListener("click", acceptAnswer);
  $("btnRemoteJoin").addEventListener("click", join);
  $("btnRemoteStop").addEventListener("click", stopHost);
  $("btnRemoteBannerStop").addEventListener("click", stopHost);
  $("btnRemoteClose").addEventListener("click", () => dialog.close());
  $("btnRemoteCopyInvite").addEventListener("click", (e) => copy(inviteBox, e.currentTarget));
  $("btnRemoteCopyAnswer").addEventListener("click", (e) => copy(answerBox, e.currentTarget));
  // Leaving the visitor's window before connecting gives up; the owner's invitation stays open
  dialog.addEventListener("close", () => {
    if (visit && !visit.link.open) stopVisit();
  });
  controlToggle.addEventListener("change", () => {
    renderHost();
    syncHost();
  });
  window.addEventListener("hashchange", openFromAddress);
  window.addEventListener("pagehide", () => {
    stopHost();
    stopVisit();
  });
  onLanguageChange(() => {
    renderHost();
    if (dialog.open) open(!hostView.classList.contains("hidden"));
  });
  renderHost();

  return { push, syncHost, onBlock, openFromAddress };
}
