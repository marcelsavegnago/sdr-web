// Remote access: the direct, encrypted connection (WebRTC) between the owner and one visitor.
// The codes carry the certificate fingerprints of both sides, so only whoever received the
// invitation, and whose answer the owner accepted, can connect.
import { decodeCode, encodeCode } from "./remote-protocol.js";

// Tells each browser its own internet address, and sees nothing else. Only used when the owner
// chooses to share outside the local network; otherwise no outside service is contacted.
export const ADDRESS_SERVER = "stun:stun.cloudflare.com:3478";
const GATHER_MS = 4_000;
const CONNECT_MS = 30_000;
const LIVE_QUEUE_BYTES = 32_000; // on a slow network, skip spectrum lines instead of delaying them
const AUDIO_BPS = 64_000;

/** Music quality in stereo, instead of the default tuned for calls. */
export function tuneOpus(sdp) {
  const payload = /^a=rtpmap:(\d+) opus\/48000/im.exec(sdp)?.[1];
  if (!payload) return sdp;
  return sdp.replace(
    new RegExp(`^(a=fmtp:${payload} )([^\\r\\n]*)`, "m"),
    (all, head, params) => `${head}${params.replace(/;?(stereo|sprop-stereo|maxaveragebitrate)=\d+/g, "")};stereo=1;sprop-stereo=1;maxaveragebitrate=${AUDIO_BPS}`
  );
}

function gathered(pc) {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, GATHER_MS); // go on with the addresses found so far
    pc.addEventListener("icegatheringstatechange", () => {
      if (pc.iceGatheringState !== "complete") return;
      clearTimeout(timer);
      resolve();
    });
  });
}

/**
 * One connection. Callbacks: onOpen(), onEnd(reason), onMessage(text), onLive(buffer).
 * reason: "failed" when it never connected, "ended" when it was open, "closed" by this side.
 */
export class RemoteLink {
  constructor({ wan = false, onOpen, onEnd, onMessage, onLive }) {
    this.wan = wan;
    this.onEnd = onEnd;
    this.open = false;
    this.ended = false;
    this.id = null;
    this._timer = null;
    const pc = (this.pc = new RTCPeerConnection({ iceServers: wan ? [{ urls: ADDRESS_SERVER }] : [] }));
    this.control = pc.createDataChannel("control", { negotiated: true, id: 0 });
    this.live = pc.createDataChannel("live", { negotiated: true, id: 1, ordered: false, maxRetransmits: 0 });
    this.live.binaryType = "arraybuffer";
    this.control.onopen = () => {
      clearTimeout(this._timer);
      this.open = true;
      onOpen();
    };
    this.control.onmessage = (e) => onMessage(e.data);
    this.live.onmessage = (e) => onLive?.(e.data);
    this.control.onclose = () => this._end(this.open ? "ended" : "failed");
    pc.onconnectionstatechange = () => {
      // The visitor's browser gives up on an answer that takes long to be accepted, and recovers
      // when the owner's side starts: before opening, only the owner's timer decides.
      if (pc.connectionState === "failed" && this.open) this._end("ended");
    };
  }

  /** Owner: returns the invitation. */
  async invite(stream) {
    const [track] = stream.getAudioTracks();
    track.contentHint = "music";
    const audio = this.pc.addTransceiver(track, { direction: "sendonly", streams: [stream] });
    const opus = RTCRtpReceiver.getCapabilities?.("audio")?.codecs.filter((c) => c.mimeType === "audio/opus");
    if (opus?.length) audio.setCodecPreferences?.(opus);
    this.id = crypto.randomUUID();
    return this._describe("offer", await this.pc.createOffer());
  }

  /** Owner: takes the visitor's answer. Returns false when it is not the answer to this invitation. */
  async accept(text) {
    const answer = await decodeCode(text, "answer");
    if (!answer?.compatible || answer.id !== this.id || this.pc.signalingState !== "have-local-offer") return false;
    await this.pc.setRemoteDescription({ type: "answer", sdp: answer.sdp });
    this._waitOpen();
    return true;
  }

  /** Visitor: takes a decoded invitation and returns the answer. */
  async join(offer, onStream) {
    this.id = offer.id;
    this.pc.ontrack = (e) => onStream(e.streams[0] || new MediaStream([e.track]));
    await this.pc.setRemoteDescription({ type: "offer", sdp: offer.sdp });
    return this._describe("answer", await this.pc.createAnswer());
  }

  async _describe(type, description) {
    await this.pc.setLocalDescription({ type, sdp: tuneOpus(description.sdp) });
    await gathered(this.pc);
    return encodeCode({ type, id: this.id, sdp: this.pc.localDescription.sdp, wan: this.wan });
  }

  _waitOpen() {
    this._timer = setTimeout(() => this._end("failed"), CONNECT_MS);
  }

  send(msg) {
    if (this.control.readyState === "open") this.control.send(JSON.stringify(msg));
  }

  get liveReady() {
    return this.live.readyState === "open" && this.live.bufferedAmount < LIVE_QUEUE_BYTES;
  }

  sendLive(buffer) {
    this.live.send(buffer);
  }

  close() {
    this._end("closed");
  }

  _end(reason) {
    if (this.ended) return;
    this.ended = true;
    clearTimeout(this._timer);
    this.pc.close();
    this.onEnd(reason);
  }
}
