# SDR Web — Console SDR RX-Only no Navegador (WebUSB + PWA)

Console SDR profissional **100% estático** (zero servidor, zero bundler) rodando direto no navegador via **WebUSB**, com suporte **RX-only** para **HackRF One** e **RTL-SDR** (+ **Modo Demo** sintético completo), publicado no GitHub Pages:

👉 **[https://marcelsavegnago.github.io/sdr-web/](https://marcelsavegnago.github.io/sdr-web/)**

## Segurança RX-Only
- O driver WebUSB do HackRF One (`js/hackrf.js`) é estritamente **somente recepção**: implementa apenas `TRANSCEIVER_MODE_OFF (0)` e `TRANSCEIVER_MODE_RECEIVE (1)`, sem nenhum comando de transmissão (`TX`, `TXVGA`, etc.), verificado em testes automatizados.

## Recursos

### Fase 1 — Console SDR + DSP em Web Worker
- **WebUSB RX-Only:** HackRF One e RTL-SDR (R820T/R820T2) no Chrome/Edge/Brave (Desktop e Android via USB-OTG).
- **Motor DSP em Web Worker (`js/dsp-worker.js`):** FFT `1024 / 2048 / 4096` com **Peak Hold**, **S-meter** (`S1–S9+40 dB`), **AGC** (`fast / medium / slow / off`) e 6 demoduladores (**WFM, NFM, AM, USB, LSB, CW**) com filtro Butterworth de 4ª ordem e largura ajustável.
- **Espectro + Waterfall HiDPI:** zoom `1×–16×`, pan na régua/Shift+arraste, bordas do filtro e linha de squelch arrastáveis, 4 paletas (`Classic`, `Viridis`, `Turbo`, `Magma`), VFO digital com dígitos clicáveis/roláveis e gravação `.wav` (manual ou auto-gravar no squelch).
- **PWA instalável** (`manifest.webmanifest` + `sw.js`).

### Fase 2 — Memórias, Scanner Automático & Decodificadores ao Vivo
- **Banco de Memórias (`js/memories.js`):** persistência em `localStorage`, pré-populado com frequências úteis (Aviação SBRP, FM, APRS Brasil, HAM VHF/UHF, Demo CW/SSB), CRUD completo, busca e filtro por grupo, **Importar/Exportar JSON e CSV** (RFC 4180 com deduplicação) e **marcadores clicáveis no topo do espectro**.
- **Scanner Automático (`js/scanner.js`):** varredura por **Memórias** (por grupo) ou por **Faixa (Range)** com passo configurável (`12.5 / 25 / 50 / 100 kHz`), controles de `Dwell` e `Hold`, botão **Pular (Skip)** de canais ruidosos, integração com **Auto-gravar `.wav`** e **Log de hits**.
- **Decodificadores ao Vivo (`js/decoders.js`):**
  - **Morse CW (`CwDecoder`):** filtro Goertzel `700 Hz`, limiar adaptativo, estimativa automática de WPM (`8–35 WPM`) e tabela ITU completa.
  - **APRS AFSK 1200 / AX.25 (`AprsDecoder`):** demodulador Bell 202 (`1200 / 2200 Hz`), PLL de bit, NRZI, HDLC (`0x7E` + bit-unstuffing), verificação real de **CRC-16 CCITT** e parser AX.25 completo.
  - **FM RDS (`RdsDecoder` — IEC 62106):** extração da subportadora `57 kHz` do MPX em modo WFM, Costas loop BPSK `1187.5 bps`, sincronização de blocos com **CRC-10** (offsets A/B/C/C'/D) e decodificação de **PI**, **PS** e **RadioText (RT)**.

## Testes locais
```bash
node --test tests/*.test.mjs
```

## Licença
MIT

## Fase 3 — Aviação & Mapa Radar ao Vivo
- **Decodificador ADS-B Mode-S (1090 MHz, 2 MSPS):** detecção física de preâmbulo (8 µs) + 112 bits PPM + **CRC-24 Mode-S (`0xFFF409`)**, parser DF17 (TC 1–4 callsign, TC 9–18 altitude + CPR global Even/Odd e local, TC 19 velocidade/proa/razão vertical) e `AdsbTracker` com trilhas e expiração automática (TTL 90 s).
- **Decodificador ACARS (131,550 MHz AM):** demodulador MSK 2400 baud (1200/2400 Hz), checagem de paridade ímpar e **CRC-16 CCITT (`0x1021`)**, extraindo matrícula, voo, label e texto.
- **Mapa Radar Interativo (Espectro / Mapa Radar / Dividido):** plota aeronaves ADS-B (ícones rotacionados pela proa + trilhas) e estações **APRS** (parser de posição `!`/`=`/`/`/`@`), com alternância em 1 clique entre **Radar Vetorial offline** (Canvas HiDPI, 100% funcional sem internet/PWA) e **Mapa Dark (Leaflet + CartoDB Dark Matter)**.
- **Modo Demo completo:** teste ADS-B em 1090,000 MHz (3 aeronaves em movimento ao redor do SBRP), ACARS em 131,550 MHz AM e APRS em 144,390 MHz NFM sem nenhum hardware conectado.
