// Continuous bulk IN streaming for WebUSB receivers (RX-only).
//
// Several transfers stay queued in the USB host at all times. With a single
// outstanding transfer the host stops polling the radio between a completion
// and the next request, and the radio's small internal buffer overflows.

/**
 * Blocks that hold `seconds` of signal. The faster the radio, the more blocks it takes
 * to ride out the same pause of the browser.
 */
export function blocksFor(seconds, sampleRate, pairsPerBlock, min) {
  return Math.max(min, Math.ceil((seconds * sampleRate) / pairsPerBlock) || 0);
}

/**
 * Read a bulk IN endpoint until `isActive()` turns false or a transfer fails.
 * Data is delivered strictly in submission order. The returned promise settles
 * only when no transfer is left pending.
 * queueDepth: () => number of transfers to keep queued; it may change while streaming.
 */
export async function streamBulkIn({
  device,
  endpoint = 1,
  transferBytes,
  queueDepth,
  isActive,
  onData,
  onError,
}) {
  const pending = [];
  const submit = () => {
    // Settle errors into values so a queued failure is never an unhandled rejection.
    let transfer;
    try {
      transfer = device.transferIn(endpoint, transferBytes);
    } catch (err) {
      transfer = Promise.reject(err);
    }
    pending.push(transfer.then((res) => ({ res }), (err) => ({ err })));
  };
  const drain = async () => {
    while (pending.length) await pending.shift();
  };

  try {
    while (isActive()) {
      while (pending.length < queueDepth()) submit();
      const { res, err } = await pending.shift();
      if (!isActive()) break;
      if (err) throw err;

      if (res.status === "stall") {
        // A halted endpoint fails every queued transfer: collect them all, then clear once.
        await drain();
        if (!isActive()) break;
        await device.clearHalt("in", endpoint);
        continue;
      }
      while (pending.length < queueDepth()) submit(); // refill before processing, so the queue never runs short
      if (res.status === "ok" && res.data && res.data.byteLength > 0) {
        onData(new Uint8Array(res.data.buffer, res.data.byteOffset, res.data.byteLength));
      }
    }
  } catch (err) {
    if (isActive() && onError) onError(err);
  }
  await drain();
}
