# SDR Web — Console SDR RX-Only via WebUSB

Console SDR profissional **100% estático no navegador**, sem servidor e sem bundler, servido diretamente pelo **GitHub Pages** em HTTPS:

- **Demo ao vivo:** https://marcelsavegnago.github.io/sdr-web/

## Recursos (Fase 1)

- **WebUSB RX-Only:** suporte nativo no navegador (Chrome, Edge, Brave no desktop e Android via USB-OTG) para **HackRF One** e **RTL-SDR (RTL2832U + R820T/R820T2)**, além de **Modo Demo** com sinais IQ sintéticos para testar todos os modos sem rádio conectado.
- **Segurança estritamente RX-Only:** o driver do HackRF implementa apenas os modos `OFF (0)` e `RECEIVE (1)` — zero comandos de transmissão (`TX`) ou `TXVGA`.
- **Motor DSP em Web Worker (zero-copy):** processamento de FFT e demodulação fora da thread da interface com transferência de `ArrayBuffer` e fallback transparente na thread principal.
- **6 Demoduladores com largura de banda ajustável:**
  - `WFM` (100–250 kHz, de-ênfase 75 µs)
  - `NFM` (5–30 kHz, de-ênfase 75 µs)
  - `AM` (4–20 kHz, envelope + DC blocker + AGC)
  - `USB` / `LSB` (1–6 kHz, deslocamento de banda lateral + filtro complexo + AGC)
  - `CW` (200–1500 Hz, filtro estreito + tom BFO 700 Hz + AGC)
- **Espectro + Waterfall HiDPI:**
  - Zoom `1×–16×` (roda do mouse ou botões) e Pan (arraste na régua ou `Shift+arraste`).
  - **Filtro passband interativo:** arraste o centro para sintonizar ou as bordas esquerda/direita para alterar `bandwidthHz` em tempo real.
  - **4 paletas de Waterfall:** `Classic`, `Viridis`, `Turbo` e `Magma`.
  - **Peak Hold** com reset, linha de squelch arrastável, tooltip de frequência/dB e **S-meter graduado** (`S1–S9+40 dB`).
  - FFT selecionável (`1024 / 2048 / 4096` pontos) e AGC (`Fast / Medium / Slow / Off`).
- **VFO Digital Interativo:** clique na metade superior/inferior ou role a roda do mouse sobre qualquer dígito (`100 MHz` até `1 Hz`) ou digite a frequência direta em MHz.
- **Gravação `.wav`:** gravação manual ou automática por squelch com player integrado e download PCM 16-bit mono.
- **PWA Instalável:** manifesto, ícone vetorial e Service Worker (`network-first`) para instalação como app no desktop e no Android.

## Atalhos de Teclado

| Tecla | Ação |
| --- | --- |
| `1`–`6` | Alternar modo (`WFM / NFM / AM / USB / LSB / CW`) |
| `←` / `→` | Sintonia fina (± passo do modo) |
| `+` / `-` | Zoom no espectro |
| `M` | Mudo / ativar áudio |
| `R` | Iniciar / parar gravação `.wav` |
| `Space` | Pausar / retomar áudio |

## Testes locais

```bash
node --test tests/dsp.test.mjs
```

## Licença

MIT
