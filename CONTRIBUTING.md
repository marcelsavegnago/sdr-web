**English** · [Português (BR)](CONTRIBUTING.pt-BR.md)

# Contributing to SDR Web

You can help without programming: a report from someone with a different radio is often what the project needs most. Write in Portuguese, English, or Spanish.

## Test with your radio

These parts have never been confirmed with a real device or signal:

| What | What you need |
| --- | --- |
| **RTL-SDR** with an R820T or R820T2 tuner | The dongle. Tuning to an FM station is already a useful test. The RTL-SDR Blog V4 and V4L do not work yet |
| **Ships (AIS)** | A HackRF or RTL-SDR near the sea or a river with commercial traffic |
| **Pagers (POCSAG)** | A pager network in range, such as DAPNET, the amateur radio network on 439.9875 MHz |
| **Digital radio (DMR)** | A DMR network in range that announces itself: Tier III, Capacity Plus, Connect Plus or XPT. The color code and voice activity are confirmed: the network, the cipher and the data packets are still missing. Do not attach the capture, which is someone else's communication |
| **Digital radio (P25 and NXDN)** | A P25 Phase 1 or NXDN network in range. The access code, the network and the control channel of P25 are confirmed: its voice activity, cipher and data packets are still missing, and so is all of NXDN, which has only read recordings from other receivers. Tell what showed up, without saying whose network it is or attaching the capture, which is someone else's communication |
| **Aircraft messages (VDL2)** | A HackRF or RTL-SDR with an antenna for the airband, near an airport or a busy route, on 136.975 MHz |
| **Weather balloons (RS41)** | A HackRF or RTL-SDR with an antenna for 400 MHz, in range of a weather station that launches Vaisala RS41 radiosondes |
| **Satellites** | A HackRF or RTL-SDR with an antenna for 137 MHz (Meteor-M images) or 437 MHz and a view of the sky, during a pass shown in the Satellites card |
| **Amateur radio (FT8)** | A HackRF with a shortwave antenna, such as 10 meters of wire. One real station has been received so far, on 7.074 MHz: other bands and longer distances are missing |

Tell us how it went with the [radio test form](https://github.com/marcelsavegnago/sdr-web/issues/new?template=2-radio-test.yml), even if everything worked or nothing appeared.

## Report a bug

Use the [bug form](https://github.com/marcelsavegnago/sdr-web/issues/new?template=1-bug.yml). It asks for the version, shown in the **Ajuda** (Help) tab, and the text from **Rádio → Diagnóstico da recepção → Copiar diagnóstico** (reception diagnostics), which contains no location.

For ideas and questions, [open a blank issue](https://github.com/marcelsavegnago/sdr-web/issues/new).

## Before sharing a capture

Everything on GitHub is public, and an attachment becomes public as soon as it uploads.

- **A capture may reveal your region.** It holds everything the radio received, plus the date and frequency. Local stations, and ships or aircraft with a position, show where you are. So do screenshots of the map.
- **Pager messages may be private.** Do not publish their text or addresses, or captures that contain them. Just say how many messages appeared and whether they were readable.
- **Do not share other people's conversations.** Know the law in your country before recording or publishing.

To record, use **Sinal bruto (I/Q)** (raw signal) in the **REC** tab and download the `.sigmf` file. A few seconds are enough: 2 MSPS takes about 4 MB per second. GitHub does not accept `.sigmf` attachments, so compress the file as a `.zip` of up to 25 MB.

Captures can also become automated tests: see [`tests/captures/`](tests/captures/README.md) (in Portuguese).

## Change the code

For a large change, open an issue first so we can agree on the approach.

The project has three fixed rules:

1. **Receive only.** No transmission code in the radio drivers.
2. **No dependencies.** The only exceptions are Leaflet, used by the online map, and satellite.js, used for orbits. Both are in `vendor/`.
3. **No build step.** The files in the repository are the ones the browser runs.

The [README](README.md#project-architecture) describes the modules and [how to run the app and the tests](README.md#running-locally-and-tests). Before opening a pull request:

- Run `node --test tests/*.test.mjs`. If you changed the interface, run the browser tests too.
- Add a test for what you fixed or created. A new decoder also needs a simulated signal in Demo mode, so anyone can try it without a radio.
- Say what you tested with a real radio and what you tested only with simulated signals.
- If you changed application files, increase the version and describe the change in Portuguese in `CHANGELOG.md`, [as the README explains](README.md#running-locally-and-tests). Changes only to documentation or tests keep the version.
- If the interface or a decoder changed, update [`MANUAL.md`](MANUAL.md). If you do not write Portuguese, say so in the pull request.
- Write commits and the pull request title in English, as `type(scope): summary`. For example: `fix(scanner): ignore stale hits after retuning`.

Contributions are published under the project's [MIT License](LICENSE).
