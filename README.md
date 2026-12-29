# SDR Web

Receptor SDR **100% no navegador via WebUSB** — sem backend, sem servidor e sem etapa de build.

🔗 **Acesse online (GitHub Pages):** https://marcelsavegnago.github.io/sdr-web/

## Recursos

- **Suporte WebUSB (RX-only):**
  - **HackRF One** (`VID 0x1d50`, `PID 0x6089`) — LNA, VGA, Pré-amp RF, sintonia de 1 MHz a 6 GHz.
  - **RTL-SDR** (`RTL2832U` + `R820T`/`R820T2`, `0x0bda:0x2838` e `0x0bda:0x2832`) — AGC e ganho manual.
  - **Modo Demo** integrado — gera sinais I/Q sintéticos em tempo real (Aviação AM, Rádio FM WFM, APRS/HAM NFM) para testar sem hardware.
- **Espectro (FFT) + Waterfall ao vivo** interativos (clique ou arraste para sintonizar dentro da banda; duplo clique para centralizar).
- **Demodulação em tempo real no navegador:** **AM**, **NFM** e **WFM** com squelch ajustável (histerese + hold) e áudio via Web Audio API (`AudioWorklet` com fallback).
- **Presets rápidos:** Aviação SBRP (`119,750` e `126,800 MHz` AM), Rádio FM (`99,5 MHz` WFM), APRS (`144,390 MHz` NFM), HAM VHF (`146,520 MHz` NFM) e HAM UHF (`438,950 MHz` NFM).
- **Gravação WAV no navegador:** gravação manual ou automática por squelch, com player embutido e download direto em PCM 16-bit mono.
- **Interface responsiva:** pronta para desktop, tablet e celular Android (via cabo OTG).

## Segurança — Operação estritamente RX-only

O driver do HackRF One em `js/hackrf.js` implementa **exclusivamente** os modos `OFF (0)` e `RECEIVE (1)`. Nenhum comando de transmissão ou controle de ganho TX existe no código. Todo o DSP roda localmente na aba do navegador.

## Requisitos de navegador e sistema operacional

- **Navegador:** Chrome, Edge ou Brave (Desktop ou Android) acessando via **HTTPS** (ou `localhost`). Firefox e Safari não possuem suporte a WebUSB (mas rodam o Modo Demo).
- **Linux:** nenhum outro programa pode estar usando o SDR ao mesmo tempo (ex.: pause serviços como `vigia-hackrf.service`, `rtl_tcp` ou GQRX). Se necessário, configure regras `udev` com permissão para o seu usuário (`MODE="0666"` ou grupo `plugdev`).
- **Windows:** instale o driver **WinUSB** via [Zadig](https://zadig.akeo.ie/) no HackRF One ou na `Interface 0` do RTL-SDR.
- **Android:** conecte o SDR via cabo **OTG** e abra o link no Chrome/Edge/Brave.

## Testes locais

```bash
# Verificar sintaxe e rodar testes unitários (Node.js 18+)
node --test tests/dsp.test.mjs

# Servir localmente (sem build)
python3 -m http.server 8080
```

## Licença

MIT — veja [LICENSE](LICENSE).
