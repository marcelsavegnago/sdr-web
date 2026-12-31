**English** · [Português (BR)](README.pt-BR.md) · [Español](README.es.md)

<div align="center">

<img src="icons/icon.svg" alt="SDR Web icon" width="80" height="80" />

# SDR Web

**A receive-only software-defined radio console that runs entirely in your browser.**<br />
Connect a HackRF One or RTL-SDR over WebUSB, explore the spectrum, and decode aircraft, weather sensors, and satellite images — with no build step and no backend.

[![Live demo on GitHub Pages](https://img.shields.io/badge/GitHub%20Pages-Live%20Demo-2ea44f?style=for-the-badge&logo=githubpages&logoColor=white)](https://marcelsavegnago.github.io/sdr-web/)
[![RX-only](https://img.shields.io/badge/Radio-RX--ONLY-blue?style=for-the-badge)](#strictly-rx-only-safety-and-legal-use)
[![Zero build](https://img.shields.io/badge/Zero%20Build-Pure%20ES%20Modules-f7df1e?style=for-the-badge&logo=javascript&logoColor=black)](#project-architecture)
[![WebUSB](https://img.shields.io/badge/WebUSB-HackRF%20%26%20RTL--SDR-orange?style=for-the-badge)](#getting-started)
[![MIT License](https://img.shields.io/badge/License-MIT-green?style=for-the-badge)](LICENSE)

### [▶ Open SDR Web live on GitHub Pages](https://marcelsavegnago.github.io/sdr-web/)

**[Manual (Portuguese)](MANUAL.md)** · **[Release notes (Portuguese)](CHANGELOG.md)**

No hardware yet? Click **Demo** to explore the console with simulated signals.

</div>

---

- [Preview](#preview)
- [Features](#features)
- [Strictly RX-only: safety and legal use](#strictly-rx-only-safety-and-legal-use)
- [Getting started](#getting-started)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Project architecture](#project-architecture)
- [Running locally and tests](#running-locally-and-tests)
- [Contributing](#contributing)
- [License](#license)

## Preview

All screenshots below were captured from the running app in **Demo** mode, using simulated signals. They show the Brazilian Portuguese interface; the app is also available in English and Spanish.

### Main console — spectrum, waterfall, and RDS

![SDR Web main console tuned to 99.500 MHz WFM, showing the spectrum, waterfall, S-meter, and decoded RDS](docs/screenshots/console-spectrum.png)

### ADS-B radar — aircraft tracking

![SDR Web split view at 1090 MHz with ADS-B aircraft markers, flight trails, and the aircraft table](docs/screenshots/radar-adsb.png)

### Image decoders — SSTV

![SDR Web Decoders tab showing an SSTV image decoded line by line at 145.800 MHz](docs/screenshots/decoders-images.png)

## Features

### Hardware and connectivity

- **HackRF One via WebUSB:** direct browser access, with LNA, VGA, and RF preamplifier controls (1 MHz–6 GHz).
- **RTL-SDR via WebUSB:** support for RTL2832U dongles with R820T/R820T2 tuners (24 MHz–1.766 GHz), including automatic and manual tuner gain.
- **Demo mode:** generates synthetic I/Q signals for every demodulation mode and decoder, so you can try the entire app without connecting any hardware.
- **Installable PWA:** a web app manifest and a service worker cache the application for offline use after the first visit.
- **Responsive layout:** works on desktops, tablets, and phones. On Android, use Chrome and a USB-OTG adapter to connect your SDR.
- **Three languages:** English, Portuguese (Brazil), and Spanish. The app follows the browser language and can be switched in the Visual tab without stopping reception.

### Web Worker DSP and visualization

- **DSP off the main thread:** signal processing and decoding run in a module Web Worker, keeping the interface responsive.
- **Spectrum and waterfall:** HiDPI rendering, selectable **1024 / 2048 / 4096**-point FFT, peak hold, averaging, **1×–16×** zoom and pan, and four palettes (Classic, Viridis, Turbo, Magma).
- **Six demodulators:** `WFM`, `NFM`, `AM`, `USB`, `LSB`, and `CW`, with adjustable bandwidth, a **4th-order Butterworth** channel filter for the narrow modes, and a FIR filter that rejects neighboring stations.
- **Signal conditioning:** I/Q DC offset removal and continuous resampling to an exact **48,000 Hz**, plus fast, medium, slow, or disabled AGC and a squelch that is automatic (opens 6 dB above the measured noise; always open in SSB and CW) or set by hand. The automatic squelch does not silence the decoders.
- **Antenna power (HackRF):** turns on 3.3 V (up to 50 mA) for active antennas. It asks for confirmation, never turns on by itself, and turns off on disconnect.
- **FM stereo:** separates the left and right channels of broadcast stations, blending gradually to mono as the signal weakens. Recordings are saved in stereo.
- **Noise handling:** three-level noise reduction, whistle notch (automatic or manual), and impulse blanker. They only affect the audio you hear and record, except the blanker, which acts before demodulation. ADS-B and 433 MHz always receive the original signal.
- **Metering and tuning:** S-meter (S1–S9+40 dB), SNR and clipping indicators, a digital VFO with clickable and scrollable digits, and direct frequency entry. Drag the filter edges or the squelch line directly on the spectrum.
- **Audio recording:** manual or squelch-triggered 16-bit PCM WAV recording. Audio recordings and I/Q captures are kept by the browser, on your disk, until you delete them; past 1 GB, the oldest automatic audio clips are removed.
- **Raw I/Q recording and playback:** save everything the radio receives as a [SigMF](https://sigmf.org) capture (up to 1 GB) and play it back later as if it were a radio. Captures from other programs also open (`ci8`, `cu8`, `ci16_le`, and `cf32_le`).
- **Watched channels:** up to 4 voice channels (NFM or AM) in the same band are received along with the tuned one. Each transmission is recorded and logged, and they can be heard at the same time.
- **Event log:** aircraft, ships, ACARS and APRS messages, pager calls (without their text), sensors, stations, subtones, scanner hits, recordings, radio dropouts and an hourly reception summary are kept in the browser (up to 50,000), with search, filters and CSV export.
- **Automatic reconnection:** if the USB cable comes loose, reception resumes by itself when the radio is back, with the same tuning, rate and scanner. Antenna power comes back off.
- **Stays awake:** while the radio is receiving and the page is visible, the computer does not go to sleep. It can be turned off in the Radio tab.
- **Remote access (off by default):** another browser can listen to the radio and, if the owner allows it, tune it. The connection is direct and encrypted (WebRTC), opened by an invitation, for one visitor at a time, with codes exchanged by hand. Across different networks, an option makes both browsers ask a public Cloudflare STUN server for their own address; networks that block direct connections are not supported. The RF preamplifier and the antenna power cannot be switched on remotely, and the receiver position is not sent. Tested with a HackRF between two tabs of one computer; two real networks are still to be tested.
- **Reception diagnostics:** the **LOSS** indicator counts lost samples: blocks discarded by the computer, gaps in USB delivery, and overruns reported by the HackRF firmware (USB API 1.06 or later).
- **Frequency correction:** adjust the crystal error in ppm, or measure it against a strong FM station. Each type of radio keeps its own value.

### Memories and smart scanner

- **Memory bank:** comes with presets for aviation, broadcast FM, APRS, amateur radio, and satellites. Save, edit, search, and filter channels by group; clickable markers appear above the spectrum. Memories persist in `localStorage`, and new built-in presets are merged automatically. Volume, squelch, display settings, and the last channel are also remembered between visits.
- **Import and export:** exchange memories as JSON or RFC 4180 CSV, with duplicate detection.
- **Memory and range scanning:** scan saved channels (optionally within a single group) or sweep a frequency range in 12.5, 25, 50, or 100 kHz steps, with configurable dwell and hold times.
- **Hunter:** for those who do not know what to look for. It checks the likeliest places, sweeps 30 to 1000 MHz, stops at promising signals for the decoders to try, and explains what it found in cards, marked as confirmed or probable. Tested with simulated signals and I/Q recordings; not yet live with a radio.
- **Band sweep:** hops through a wide range (25 to 1800 MHz in about 5 minutes on the HackRF) and lists the signals found, with frequency, width, and strength. It tells steady signals from brief and broad ones, sets probable interference apart, and exports to CSV. Used live with a HackRF from 30 to 1000 MHz; not yet with an RTL-SDR.
- **DC spike avoidance:** the scanner, and manual tuning on the HackRF, set the hardware **+200 kHz** above the target channel and shifts the signal back digitally, keeping the HackRF's center DC spike out of the channel.
- **Normalized SNR detection:** uses a channel-bandwidth-normalized SNR threshold (default 12 dB), independent of the listening squelch. Retuning resets the detector and discards stale Worker data.
- **Limits and noise control:** maximum time per channel (default 15 seconds, adjustable up to 60 seconds or unlimited), a **60-second cooldown** for channels that reach that limit, and a **Pular (Skip)** button to ignore noisy channels for the session.
- **Clickable history:** click any hit to stop scanning and tune to its frequency and mode. Tuning manually also stops the scanner.
- **Auto-record with metadata:** starts a WAV recording only after a signal has been sustained for **150 ms**, without interrupting an ongoing manual recording. WAV files embed frequency, mode, bandwidth, source, and peak SNR as standard `LIST/INFO` metadata.

### Live decoders and radar map

| Decoder | What it does | Demo / suggested frequency |
| --- | --- | --- |
| **ADS-B** | Detects Mode-S preambles and PPM frames, verifies CRC-24, and decodes **DF17** callsigns, altitudes, CPR positions, speeds, headings, and vertical rates. Aircraft expire after 90 seconds of inactivity. | 1090 MHz, 2 MSPS |
| **ACARS** | Demodulates 2400-baud MSK, checks parity and CRC-16, and extracts aircraft registration, flight, label, and message text. | 131.550 MHz AM |
| **VDL2** | Receives VDL Mode 2, the newer digital network between aircraft and ground (D8PSK at 31.5 kbit/s). Decodes at once all of the 16 channels from 136.600 to 136.975 MHz that fit in the received band, corrects errors with Reed-Solomon, checks CRC-16, and shows addresses, ACARS messages, and the airports served by ground stations. Checked against a public recording of real traffic; not yet confirmed live. | 136.975 MHz |
| **APRS** | Demodulates 1200-baud AFSK (Bell 202), validates HDLC and CRC-16, parses AX.25 packets, and plots stations on the map (uncompressed, compressed, and Mic-E positions). | 144.390 MHz NFM (Demo), 145.570 MHz in Brazil |
| **AIS** | Receives both channels at once (9600-baud GMSK), checks CRC-16, and shows ships on the map with name, speed, course, type, and destination, plus base stations and buoys. Exports NMEA 0183. Tested with simulated signals only. | 161.975 and 162.025 MHz NFM |
| **POCSAG** | Reads pagers at 512, 1200, and 2400 baud, correcting up to two bits per codeword (BCH): address, function, and text or numeric message. Tested with simulated signals only. | 439.9875 MHz NFM (Demo and the DAPNET amateur network) |
| **DMR** | Identifies DMR digital radio (4FSK at 9600 bit/s) without opening the voice: color code, repeater or radio, network number and type (Tier III, Capacity Plus, Connect Plus, XPT) with the rest channel, whether someone is talking in each slot, for how long and with which cipher, and how many data packets of each kind went by. It does not show the numbers of who is talking, nor any text or position, and decrypts nothing. Color code and voice activity confirmed with a HackRF on real networks; network, cipher and data, with simulated signals and published messages only. | 438.500 MHz NFM (Demo) |
| **P25 / NXDN** | Identifies P25 Phase 1 and NXDN (4800 and 9600 bit/s) digital radio without opening the voice: access code (NAC or RAN), network and site numbers, whether someone is talking, for how long and with which cipher, and how many data packets went by. It does not show the numbers of who is talking, nor messages or positions, and decrypts nothing. P25 access code, network, site and control channel confirmed with a HackRF on real networks; P25 voice activity, cipher and data, and all of NXDN, with public recordings or simulated signals only. | 438.200 MHz (P25) and 438.300 MHz (NXDN) NFM (Demo) |
| **RS41** | Receives Vaisala RS41 weather balloon radiosondes (4800-baud GFSK), corrects errors with Reed-Solomon, checks the CRC-16 of each block, and shows serial number, position, altitude, climb rate, and track on the map. Tested with simulated signals only. | 400 to 406 MHz NFM (403.000 MHz in the Demo) |
| **FT8** | Reads dozens of amateur stations from around the world in one voice channel, down to about -20 dB, without needing an exact clock: callsign, signal, message, and distance, with the stations on the map. In 60 real recordings, it read 90% of the messages that WSJT-X read. One real station received with a HackRF so far. | 14.074 MHz USB (Demo), 7.074 MHz at night, and other bands |
| **RDS** | Extracts the 57 kHz subcarrier from WFM and decodes FM station data: PI, station name (PS), and RadioText (RT). | 99.500 MHz WFM |
| **CW Morse** | Uses a 700 Hz Goertzel filter and an adaptive threshold, automatically estimating speed from 8 to 35 WPM. | 144.100 MHz CW |
| **ISM 433.92 MHz** | Decodes OOK/PPM weather telemetry from **Nexus/Rubicson** and **Prologue** sensors: ID, channel, temperature, humidity, and battery status. Export as JSON or CSV. | 433.920 MHz AM |
| **CTCSS / DCS** | Detects **50 CTCSS tones** (67.0–254.1 Hz) and **104 DCS codes** (normal and inverted) in narrowband FM before voice filtering. | 146.520 MHz (88.5 Hz), 438.950 MHz (123.0 Hz) |
| **SSTV** | Automatically detects VIS codes and renders **Martin M1/M2**, **Scottie S1/S2**, **Robot 36**, and **PD120** line by line. Includes manual mode selection, slant correction, and PNG download. Received images are kept in the browser. | 437.550 MHz NFM (ISS) |
| **Meteor-M LRPT** | Receives the images of Earth sent by Meteor-M N2-4 (offset QPSK at 72 ksym/s), with Viterbi and Reed-Solomon error correction. Shows them in color or one channel at a time, with contrast enhancement, rotation, and PNG download, and keeps one image per pass in the browser. Checked against a short recording of the real satellite; not yet confirmed live. | 137.900 MHz NFM |
| **NOAA APT** | Demodulates the 2400 Hz AM subcarrier and locks onto Sync A/B. Switch between black-and-white, MSA false-color, and thermal IR palettes, then download a PNG. NOAA shut down its APT satellites (15, 18, and 19) in 2025, so this works with the simulated Demo signal. | 137.100 MHz wide NFM (Demo) |

- **Interactive radar map:** switch between **Spectrum**, **Radar Map**, and **Split** views. Aircraft markers rotate with their heading and leave flight trails; the accompanying table lists altitude, speed, heading, and distance, and ships and APRS stations appear on the same map.
- **Two map engines:** an online dark map powered by **Leaflet** and OpenStreetMap, or a built-in **offline vector radar** that needs no internet connection. Use the **Reference** button to set your receiver position, which is stored only in your browser; the default is the public location of Ribeirão Preto Airport (SBRP).
- **Range by direction:** a polar chart, also drawn on the map, keeps the farthest aircraft received in each direction. It is stored only in your browser, and exporting it warns that the shape can help to locate the antenna.
- **Antenna comparison:** measures two antennas in turns by the ADS-B messages received, and says whether the result is reliable or could come only from the aircraft that flew by.
- **Satellites:** upcoming passes of the ISS and other satellites over your position, with time, direction, and height. During a pass, the app tunes in, corrects the Doppler shift, and returns to the previous channel or scan, by itself if you allow it. Reception from a real satellite has not been confirmed yet.
- **One-click ADS-B:** the **✈ ADS-B Radar** button tunes to 1090 MHz, sets 2 MSPS, applies high receiver gain, enables the decoder, and opens the radar (split view on larger screens).
- **Decoder exports:** export decoded messages as TXT or JSON.

## Strictly RX-only: safety and legal use

SDR Web is a **100% passive receiver**.

- The WebUSB drivers for [HackRF One](js/hackrf.js) and [RTL-SDR](js/rtlsdr.js) contain **no transmission commands**. The HackRF driver implements only the **OFF (0)** and **RECEIVE (1)** transceiver modes and rejects any other mode; automated tests verify this restriction.
- The **ISM 433.92 MHz** decoder is limited to **weather telemetry** (temperature, humidity, battery, and channel). Unrecognized OOK bursts are reported only as aggregate RF statistics, such as pulse width and SNR.
- Signal processing happens locally in your browser. The project has no backend, and only the optional remote access sends reception to another browser, the one you invite; the online map requests map tiles from external providers, while the vector radar works offline. The Satellites card gets orbital elements from CelesTrak, which receives the satellite number but not your position.
- Signal encoders exist only to generate simulated Demo signals and to support testing. They do not transmit anything.

Use SDR Web in accordance with the radio and privacy laws of your country. Some frequencies and communications are restricted or protected; you are responsible for ensuring that your reception, recording, and sharing of signals are lawful.

## Getting started

1. Open **[SDR Web on GitHub Pages](https://marcelsavegnago.github.io/sdr-web/)**.
2. Connect your SDR and click **HackRF** or **RTL-SDR**, then select the device in the browser's USB prompt. To try the app without a device, click **Demo**.
3. Choose a channel in **Memories**, click the spectrum, or use the **MHz** button to enter a frequency. For aircraft, click **✈ ADS-B Radar**.
4. Adjust gain in the **Radio** tab and watch decoded data in **Decoders**.
5. Click **Stop** to stop reception or exit Demo mode. Connecting a hardware device also ends Demo mode automatically. On phones and tablets, the connection buttons are hidden while receiving: tap **Stop** first to switch radios.

You can install SDR Web as an app from the browser's address bar or menu.

### Browser and system requirements

- **Hardware reception:** use **Google Chrome, Microsoft Edge, or Brave** over HTTPS (or `localhost`), since WebUSB requires a secure context and a supported browser. In Brave, WebUSB may need to be allowed in the browser's site settings.
- **Demo mode:** works in any modern browser without WebUSB.
- **Android:** use Chrome with a USB-OTG adapter. A powered adapter may help if the phone cannot supply enough power to the SDR.
- **Windows:** install a **WinUSB** driver for your device with [Zadig](https://zadig.akeo.ie/).

### Linux USB permissions

Close any other program using the radio (for example GQRX, SDR++, dump1090, `rtl_433`, `hackrf_transfer`, or a background monitoring service) before connecting from the browser. Only one application can use the device at a time.

If the device is missing or the browser reports a permission error, add udev rules:

```bash
sudo tee /etc/udev/rules.d/70-sdr-web.rules >/dev/null <<'EOF'
# HackRF One
SUBSYSTEM=="usb", ATTR{idVendor}=="1d50", ATTR{idProduct}=="6089", MODE="0660", TAG+="uaccess"
# RTL-SDR
SUBSYSTEM=="usb", ATTR{idVendor}=="0bda", ATTR{idProduct}=="2838", MODE="0660", TAG+="uaccess"
SUBSYSTEM=="usb", ATTR{idVendor}=="0bda", ATTR{idProduct}=="2832", MODE="0660", TAG+="uaccess"
EOF
sudo udevadm control --reload-rules
sudo udevadm trigger
```

Then unplug and reconnect the device. Most Linux distributions also install these rules with their `hackrf` and `rtl-sdr` packages. If an RTL-SDR is still busy, the kernel's DVB-T driver (`dvb_usb_rtl28xxu`) may have claimed it; unloading that module lets the browser access the dongle.

### Recommended HackRF gain settings

| Use | RF amplifier | LNA | VGA |
| --- | --- | --- | --- |
| **VHF/UHF, broadcast FM, scanning** | OFF | 24 dB | 20–30 dB |
| **ADS-B 1090 MHz** | ON | 40 dB | 36–42 dB (the Radar ADS-B button uses 40 dB) |

- Start low and increase gain gradually. If the **CLIP** indicator rises above 0%, reduce the gain.
- Enabling ADS-B raises the receiver gain and does not restore it afterward. **Lower the gain again** when returning to VHF/UHF.
- For ADS-B, use a 1090 MHz or wideband antenna with a clear view of the sky, ideally near a window.
- In noisy environments, raise the scanner's **Limiar SNR** threshold to 18–20 dB.

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| <kbd>1</kbd> – <kbd>6</kbd> | Select WFM, NFM, AM, USB, LSB, or CW |
| <kbd>←</kbd> / <kbd>→</kbd> | Fine-tune down / up by the current mode's step |
| <kbd>+</kbd> / <kbd>-</kbd> | Zoom the spectrum in / out |
| <kbd>M</kbd> | Mute / unmute audio |
| <kbd>R</kbd> | Start / stop WAV recording |
| <kbd>Space</kbd> | Pause / resume audio |

With a frequency digit focused (reach it with <kbd>Tab</kbd>), <kbd>↑</kbd> / <kbd>↓</kbd> change the digit and <kbd>←</kbd> / <kbd>→</kbd> move to its neighbour.

Shortcuts are ignored while you are typing in an input or using a dropdown, and browser shortcuts (with <kbd>Ctrl</kbd>, <kbd>Alt</kbd>, or <kbd>Cmd</kbd>) keep working.

| Mouse or touch | Action |
| --- | --- |
| Click or drag on the spectrum or waterfall | Tune to that frequency |
| Drag the filter edges | Change the channel bandwidth |
| Drag the yellow line vertically | Adjust the squelch (when manual) |
| Mouse wheel or two-finger pinch | Zoom between 1× and 16× |
| <kbd>Shift</kbd> + drag, or drag the frequency ruler | Pan the spectrum |
| Click the top or bottom half of a VFO digit, or scroll over it | Increase or decrease that digit |

## Project architecture

SDR Web is a static site built with **pure ES Modules**. There are no npm dependencies, bundlers, or build steps; Leaflet, used by the optional online map, and the orbit calculations of satellite.js are included in [`vendor/`](vendor/).

```text
HackRF One / RTL-SDR (WebUSB) ─┐
                               ├─► I/Q samples ─► DSP Web Worker ─► Spectrum & waterfall
Demo signal generator ─────────┘                  • DC removal      Audio & WAV
                                                  • FFT             Decoders ─► Radar map
                                                  • Demodulation    Images
```

```text
sdr-web/
├── index.html            # Application interface
├── styles.css            # Responsive styles
├── manifest.webmanifest  # PWA manifest
├── sw.js                 # Service worker (network-first, cache fallback)
├── icons/                # Application icon
├── js/                   # Drivers, DSP, decoders, and UI modules
├── tests/                # Automated tests (Node.js test runner)
└── docs/screenshots/     # README screenshots
```

| Module | Responsibility |
| --- | --- |
| [`js/app.js`](js/app.js) | Main application controller: connections, tuning, and integration between modules |
| `js/ui-*.js` | Interface panels: memories, scanner, radar, decoders, sensors, images, and recordings |
| [`js/state.js`](js/state.js), [`js/dom.js`](js/dom.js) | Shared interface state and DOM helpers |
| [`js/i18n.js`](js/i18n.js), [`js/i18n-dom.js`](js/i18n-dom.js), [`js/lang/`](js/lang) | Interface languages: detection, selector, and dictionaries |
| [`js/tuning.js`](js/tuning.js) | Decides the hardware center frequency and digital offset |
| [`js/usb-stream.js`](js/usb-stream.js) | Continuous USB reading with several queued transfers |
| [`js/hackrf.js`](js/hackrf.js) | Receive-only HackRF One WebUSB driver |
| [`js/rtlsdr.js`](js/rtlsdr.js) | Receive-only RTL-SDR (RTL2832U + R820T/R820T2) WebUSB driver |
| [`js/demo.js`](js/demo.js) | Synthetic I/Q signal generator for Demo mode |
| [`js/dsp-worker.js`](js/dsp-worker.js) | Web Worker entry point and message passing |
| [`js/dsp.js`](js/dsp.js) | FFT, filtering, DC removal, demodulation, resampling, and decoder routing |
| [`js/spectrum.js`](js/spectrum.js) | HiDPI spectrum and waterfall renderer, zoom, pan, and palettes |
| [`js/audio.js`](js/audio.js) | Web Audio playback with a ring buffer (AudioWorklet, with ScriptProcessor fallback) |
| [`js/noise.js`](js/noise.js) | Listening noise filters: reduction, whistles, and pulses |
| [`js/stereo.js`](js/stereo.js) | FM stereo decoding |
| [`js/wav.js`](js/wav.js) | 16-bit PCM WAV encoding and recording with `LIST/INFO` metadata |
| [`js/memories.js`](js/memories.js) | Persistent memory bank, default presets, and JSON/CSV import and export |
| [`js/scanner.js`](js/scanner.js) | Memory and range scanner, SNR confirmation, cooldowns, and hit history |
| [`js/hunter.js`](js/hunter.js) | Automatic hunt: places to visit, choice of candidates, and what was found |
| [`js/sweep.js`](js/sweep.js) | Band sweep: spectrum analysis of each step, signal list, and interference hints |
| [`js/decoders.js`](js/decoders.js) | CW Morse, APRS/AX.25, and FM RDS decoders |
| [`js/aprs-position.js`](js/aprs-position.js) | APRS position formats |
| [`js/adsb.js`](js/adsb.js) | ADS-B Mode-S decoder, position decoding, and aircraft tracker |
| [`js/acars.js`](js/acars.js) | ACARS MSK demodulator and message parser |
| [`js/vdl2.js`](js/vdl2.js) | VDL Mode 2 (aviation) decoder |
| [`js/ais.js`](js/ais.js) | AIS receiver, message parser, and ship tracking |
| [`js/pocsag.js`](js/pocsag.js) | POCSAG pager decoder |
| [`js/dmr.js`](js/dmr.js) | DMR identifier, without voice |
| [`js/dmr-names.js`](js/dmr-names.js) | Names of the DMR networks |
| [`js/p25.js`](js/p25.js) | P25 Phase 1 identifier, without voice |
| [`js/nxdn.js`](js/nxdn.js) | NXDN identifier, without voice |
| [`js/four-level.js`](js/four-level.js) | What DMR, P25, and NXDN share: filters, voice totals, and test signals |
| [`js/digital-names.js`](js/digital-names.js) | Names of what the digital radio identifiers find |
| [`js/ui-digital.js`](js/ui-digital.js) | P25 and NXDN cards |
| [`js/rs41.js`](js/rs41.js) | RS41 radiosonde decoder and tracking |
| [`js/reed-solomon.js`](js/reed-solomon.js) | Reed-Solomon error correction for RS41, VDL2, Meteor-M, DMR, and P25 |
| [`js/ft8.js`](js/ft8.js) | FT8 receiver and station tracking |
| [`js/ft8-message.js`](js/ft8-message.js) | FT8 messages, CRC, and error correcting code |
| [`js/fsk.js`](js/fsk.js) | Finds the start of transmissions for AIS, POCSAG, DMR, P25, and NXDN |
| [`js/map.js`](js/map.js) | Offline vector radar and Leaflet dark map |
| [`vendor/leaflet/`](vendor/leaflet/) | Unmodified Leaflet 1.9.4, under its own [BSD 2-Clause license](vendor/leaflet/LICENSE) |
| [`js/radar-ref.js`](js/radar-ref.js) | Radar reference position |
| [`js/coverage.js`](js/coverage.js) | Range by direction, by place |
| [`js/antenna-compare.js`](js/antenna-compare.js) | Statistics of the antenna comparison |
| [`js/settings.js`](js/settings.js) | Settings and last channel, stored in the browser |
| [`js/version.js`](js/version.js) | App version number |
| [`js/recordings.js`](js/recordings.js) | Recordings list and space limit |
| [`js/event-log.js`](js/event-log.js) | Searchable event log and CSV export |
| [`js/channels.js`](js/channels.js) | Several channels received at the same time |
| [`js/wake-lock.js`](js/wake-lock.js) | Keeps the computer awake while receiving |
| [`js/remote-protocol.js`](js/remote-protocol.js) | Remote access: invitation codes, messages, and validation |
| [`js/remote-link.js`](js/remote-link.js) | Remote access: WebRTC connection |
| [`js/ui-remote.js`](js/ui-remote.js) | Remote access: sharing and visitor screens |
| [`js/reconnect.js`](js/reconnect.js) | Automatic radio reconnection |
| [`js/recording-store.js`](js/recording-store.js) | Recordings kept on disk by the browser (IndexedDB) |
| [`js/sigmf.js`](js/sigmf.js), [`js/iq-recorder.js`](js/iq-recorder.js), [`js/replay.js`](js/replay.js) | Raw I/Q captures: file format, recording, and playback |
| [`js/diagnostics.js`](js/diagnostics.js) | Lost-sample accounting |
| [`js/ppm.js`](js/ppm.js) | Frequency correction and its measurement |
| [`js/ism433.js`](js/ism433.js) | Nexus/Rubicson and Prologue weather sensor decoder |
| [`js/ctcss.js`](js/ctcss.js) | CTCSS and DCS sub-audible signaling detector |
| [`js/sstv.js`](js/sstv.js) | SSTV decoder and simulated image generator |
| [`js/lrpt.js`](js/lrpt.js) | Meteor-M LRPT decoder and simulated satellite signal |
| [`js/noaa.js`](js/noaa.js) | NOAA APT decoder, color palettes, and simulated satellite signal |
| [`js/satellites.js`](js/satellites.js) | Satellite list, orbital elements, passes, Doppler shift, and automatic tuning |
| [`vendor/satellite.js/`](vendor/satellite.js/) | The parts of satellite.js 7.2.0 used here, under its own [MIT license](vendor/satellite.js/LICENSE.md) |

## Running locally and tests

Serve the repository with any static HTTP server. Opening `index.html` directly as a file does not work, because browsers restrict ES Modules and Web Workers on `file://` URLs.

```bash
git clone https://github.com/marcelsavegnago/sdr-web.git
cd sdr-web
python3 -m http.server 8000
```

Then open `http://localhost:8000`. You can deploy the same files to any static host that provides HTTPS.

Run the automated tests with Node.js (no dependency installation needed):

```bash
node --test tests/*.test.mjs
```

To test the decoders against real signals, add captures to [`tests/captures/`](tests/captures/README.md).

These tests cover DSP and demodulation, the receive-only drivers, memories, the scanner, WAV recording, and all of the decoders. The browser tests run the interface in Demo mode and need Playwright:

```bash
npm install --no-save playwright
npx playwright install chromium
node --test tests/e2e/app.e2e.mjs
```

GitHub Actions runs both on every pull request and on every push to `main`.

If you change application files for deployment, increase the version by 1 in [`js/version.js`](js/version.js) and in `CACHE_NAME`, in [`sw.js`](sw.js), so installed PWAs replace their old caches. Describe the change at the top of [`CHANGELOG.md`](CHANGELOG.md): once on `main`, it becomes a GitHub release.

## Contributing

Bug reports, radio tests, and pull requests are welcome: see the [contributing guide](CONTRIBUTING.md) or [open an issue](https://github.com/marcelsavegnago/sdr-web/issues/new/choose). RTL-SDR, AIS, and POCSAG still need testing with real devices and signals. Please keep the project receive-only, dependency-free, and build-free, and run the test suite before submitting changes. Remove any personal location data from recordings, exports, or screenshots before attaching them to a public issue.

To add a language, copy [`js/lang/en.js`](js/lang/en.js), translate the values (the keys are the Portuguese texts in the code), and register the new file in `LANGUAGES`, in [`js/i18n.js`](js/i18n.js), and in [`sw.js`](sw.js). `node --test tests/i18n.test.mjs` lists any missing text.

## License

Released under the [MIT License](LICENSE). Copyright (c) 2026 Marcel Savegnago.

The optional online map uses [Leaflet](https://leafletjs.com/) and map data by [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, with tiles from the [OpenStreetMap standard server](https://operations.osmfoundation.org/policies/tiles/).

Satellite passes use [satellite.js](https://github.com/shashwatak/satellite-js) and orbital elements from [CelesTrak](https://celestrak.org/).
