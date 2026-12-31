[English](README.md) · **Português (BR)** · [Español](README.es.md)

<div align="center">

<img src="icons/icon.svg" alt="Ícone do SDR Web" width="80" height="80" />

# SDR Web

**Um console de rádio definido por software, somente recepção, que roda inteiramente no seu navegador.**<br />
Conecte um HackRF One ou RTL-SDR via WebUSB, explore o espectro e decodifique sinais de aeronaves, sensores meteorológicos e imagens de satélites — sem etapa de build e sem backend.

[![Demo ao vivo no GitHub Pages](https://img.shields.io/badge/GitHub%20Pages-Demo%20ao%20vivo-2ea44f?style=for-the-badge&logo=githubpages&logoColor=white)](https://marcelsavegnago.github.io/sdr-web/)
[![Somente recepção](https://img.shields.io/badge/Radio-RX--ONLY-blue?style=for-the-badge)](#garantia-estrita-rx-only-segurança-e-legalidade)
[![Sem build](https://img.shields.io/badge/Zero%20Build-Pure%20ES%20Modules-f7df1e?style=for-the-badge&logo=javascript&logoColor=black)](#arquitetura-do-projeto)
[![WebUSB](https://img.shields.io/badge/WebUSB-HackRF%20%26%20RTL--SDR-orange?style=for-the-badge)](#como-usar)
[![Licença MIT](https://img.shields.io/badge/Licen%C3%A7a-MIT-green?style=for-the-badge)](LICENSE)

### [▶ Abrir SDR Web ao vivo (GitHub Pages)](https://marcelsavegnago.github.io/sdr-web/)

**[Manual](MANUAL.md)** · **[Notas de versão](CHANGELOG.md)**

Ainda não tem um SDR? Clique em **Demo** para explorar o console com sinais simulados.

</div>

---

- [Prévia visual](#prévia-visual)
- [Recursos principais](#recursos-principais)
- [Garantia estrita RX-only: segurança e legalidade](#garantia-estrita-rx-only-segurança-e-legalidade)
- [Como usar](#como-usar)
- [Atalhos de teclado](#atalhos-de-teclado)
- [Arquitetura do projeto](#arquitetura-do-projeto)
- [Rodando localmente e testes](#rodando-localmente-e-testes)
- [Contribuindo](#contribuindo)
- [Licença](#licença)

## Prévia visual

Todas as capturas abaixo foram feitas com o aplicativo em execução no **Modo Demo**, usando sinais simulados. A interface do aplicativo está em português brasileiro.

### Console principal — espectro, waterfall e RDS

![Console principal do SDR Web sintonizado em 99,500 MHz WFM, mostrando espectro, waterfall, S-meter e RDS decodificado](docs/screenshots/console-spectrum.png)

### Radar ADS-B — acompanhamento de aeronaves

![SDR Web na visão dividida em 1090 MHz, com marcadores de aeronaves ADS-B, trilhas de voo e tabela de aeronaves](docs/screenshots/radar-adsb.png)

### Decodificadores de imagens — SSTV

![Aba de decodificadores do SDR Web mostrando uma imagem SSTV decodificada linha a linha em 145,800 MHz](docs/screenshots/decoders-images.png)

## Recursos principais

### Hardware e conectividade

- **HackRF One via WebUSB:** acesso direto pelo navegador, com controles de LNA, VGA e pré-amplificador de RF (1 MHz–6 GHz).
- **RTL-SDR via WebUSB:** suporte a dispositivos RTL2832U com sintonizadores R820T/R820T2 (24 MHz–1,766 GHz), com ganho automático e manual.
- **Modo Demo:** gera sinais I/Q sintéticos para todos os modos de demodulação e decodificadores, permitindo experimentar o aplicativo inteiro sem conectar nenhum hardware.
- **PWA instalável:** um manifesto e um service worker armazenam o aplicativo em cache para uso offline após a primeira visita.
- **Layout responsivo:** funciona em desktops, tablets e celulares. No Android, use o Chrome e um adaptador USB-OTG para conectar seu SDR.
- **Três idiomas:** português (Brasil), inglês e espanhol. O aplicativo segue o idioma do navegador e permite trocar na aba Visual, sem parar a recepção.

### Motor DSP em Web Worker e visualização

- **DSP fora da thread principal:** o processamento de sinais e a decodificação rodam em um Web Worker de módulos, mantendo a interface fluida.
- **Espectro e waterfall:** renderização HiDPI, FFT selecionável de **1024 / 2048 / 4096** pontos, retenção de pico (Peak Hold), suavização, zoom de **1×–16×** com deslocamento lateral e quatro paletas (Classic, Viridis, Turbo, Magma).
- **Seis demoduladores:** `WFM`, `NFM`, `AM`, `USB`, `LSB` e `CW`, com largura de banda ajustável, filtro de canal **Butterworth de 4ª ordem** nos modos estreitos e um filtro FIR que rejeita estações vizinhas.
- **Condicionamento de sinal:** remoção de DC no IQ e resampling contínuo para exatamente **48.000 Hz**, além de AGC rápido, médio, lento ou desligado e squelch automático (abre 6 dB acima do ruído medido; sempre aberto em SSB e CW) ou manual. O squelch automático não silencia os decodificadores.
- **Alimentação de antena (HackRF):** liga 3,3 V (até 50 mA) para antenas ativas. Pede confirmação, nunca liga sozinha e desliga ao desconectar.
- **FM estéreo:** separa os canais esquerdo e direito das emissoras, passando aos poucos para mono quando o sinal enfraquece. As gravações saem em estéreo.
- **Tratamento de ruído:** redução de ruído em três níveis, filtro de apitos (automático ou manual) e filtro de estalos. Afetam só o que se ouve e se grava em áudio, exceto o filtro de estalos, que age antes da demodulação. ADS-B e 433 MHz recebem sempre o sinal original.
- **Medidores e sintonia:** S-meter (S1–S9+40 dB), indicadores de SNR e de saturação, VFO digital com dígitos clicáveis e ajustáveis pela rolagem, e entrada direta de frequência. Arraste as bordas do filtro ou a linha de squelch diretamente no espectro.
- **Gravação de áudio:** gravação WAV PCM de 16 bits, manual ou acionada pelo squelch. Gravações de áudio e capturas I/Q ficam guardadas no navegador, no seu disco, até você excluí-las; acima de 1 GB, os áudios automáticos mais antigos são removidos.
- **Gravação e reprodução de I/Q:** salve tudo o que o rádio recebe em uma captura [SigMF](https://sigmf.org) (até 1 GB) e reproduza depois como se fosse um rádio. Capturas de outros programas também abrem (`ci8`, `cu8`, `ci16_le` e `cf32_le`).
- **Canais vigiados:** até 4 canais de voz (NFM ou AM) da mesma faixa são recebidos junto com o sintonizado. Cada transmissão é gravada e registrada, e dá para ouvi-los ao mesmo tempo.
- **Registro de eventos:** aviões, navios, mensagens ACARS e APRS, chamadas de pager (sem o texto), sensores, emissoras, subtons, acertos do scanner, gravações, quedas do rádio e um resumo por hora da recepção ficam guardados no navegador (até 50 mil), com busca, filtros e exportação em CSV.
- **Reconexão automática:** se o cabo USB soltar, a recepção volta sozinha quando o rádio reaparecer, com a mesma sintonia, taxa e scanner. A alimentação de antena volta desligada.
- **Computador acordado:** enquanto o rádio recebe e a página está visível, o computador não dorme. Dá para desligar na aba Rádio.
- **Acesso remoto (desligado por padrão):** outro navegador pode ouvir o rádio e, se o dono permitir, sintonizá-lo. A conexão é direta e cifrada (WebRTC), aberta por um convite, para um visitante por vez, com códigos trocados à mão. Entre redes diferentes, uma opção faz os dois navegadores consultarem um servidor STUN público da Cloudflare para descobrir o próprio endereço; redes que bloqueiam conexões diretas não são atendidas. O pré-amplificador de RF e a alimentação de antena não podem ser ligados à distância, e a posição do receptor não é enviada. Testado com um HackRF entre duas abas do mesmo computador; falta testar entre duas redes reais.
- **Diagnóstico da recepção:** o indicador **PERDAS** conta as falhas com perda de amostras: blocos descartados pelo computador, lacunas na entrega USB e estouros informados pelo firmware do HackRF (API USB 1.06 ou mais nova).
- **Correção de frequência:** ajuste o erro do cristal em ppm ou meça-o com uma emissora FM forte. Cada tipo de rádio guarda o próprio valor.

### Memórias e Scanner inteligente

- **Banco de memórias:** inclui predefinições de aviação, FM comercial, APRS, radioamadorismo e satélites. Salve, edite, pesquise e filtre canais por grupo; marcadores clicáveis aparecem acima do espectro. As memórias ficam salvas no `localStorage`, e novas predefinições do aplicativo são adicionadas automaticamente. Volume, squelch, visual e o último canal também são lembrados entre visitas.
- **Importação e exportação:** troque memórias em JSON ou CSV (RFC 4180), com detecção de duplicatas.
- **Varredura de memórias e de faixa:** percorra os canais salvos (opcionalmente apenas de um grupo) ou faça a varredura de uma faixa em passos de 12,5, 25, 50 ou 100 kHz, com tempos de verificação e de espera configuráveis.
- **Varredura de faixa larga:** percorre uma faixa grande (de 25 a 1800 MHz em cerca de 5 minutos no HackRF) e lista os sinais encontrados, com frequência, largura e força. Separa sinais contínuos, passageiros e largos, deixa à parte a provável interferência e exporta em CSV. Usada ao vivo com um HackRF de 30 a 1000 MHz; ainda não com um RTL-SDR.
- **Proteção contra o pico DC:** o Scanner, e a sintonia manual no HackRF, ajustam o hardware **+200 kHz** acima do canal alvo e deslocam o sinal de volta digitalmente, mantendo o pico DC central do HackRF fora do canal.
- **Detecção por SNR normalizado:** usa um limiar de SNR normalizado pela largura do canal (padrão de 12 dB), independente do squelch de áudio. Ao mudar de frequência, o detector é reiniciado e os dados antigos do Worker são descartados.
- **Limites e controle de ruído:** permanência máxima por canal (padrão de 15 segundos, ajustável até 60 segundos ou sem limite), **pausa temporária de 60 segundos** para canais que atingem esse limite e botão **Pular** para ignorar canais ruidosos durante a sessão.
- **Histórico clicável:** clique em qualquer registro para parar a varredura e sintonizar sua frequência e modo. A sintonia manual também interrompe o Scanner.
- **Gravação automática com metadados:** inicia um WAV somente após o sinal se manter por **150 ms**, sem interromper uma gravação manual em andamento. Os arquivos WAV incluem frequência, modo, largura de banda, fonte e SNR de pico como metadados padrão `LIST/INFO`.

### Decodificadores ao vivo e Mapa Radar

| Decodificador | O que faz | Frequência no Demo / sugerida |
| --- | --- | --- |
| **ADS-B** | Detecta preâmbulos Mode-S e quadros PPM, verifica o CRC-24 e decodifica mensagens **DF17** com indicativo de chamada, altitude, posição CPR, velocidade, proa e razão vertical. As aeronaves expiram após 90 segundos sem atividade. | 1090 MHz, 2 MSPS |
| **ACARS** | Demodula MSK de 2400 baud, verifica a paridade e o CRC-16 e extrai matrícula da aeronave, voo, rótulo e texto da mensagem. | 131,550 MHz AM |
| **VDL2** | Recebe o VDL Modo 2, a rede digital mais nova entre aviões e solo (D8PSK de 31,5 kbit/s). Decodifica ao mesmo tempo os 16 canais de 136,600 a 136,975 MHz que couberem na faixa recebida, corrige erros com Reed-Solomon, verifica o CRC-16 e mostra endereços, mensagens ACARS e os aeroportos que as estações de solo atendem. Conferido com uma gravação pública de tráfego real; ainda não confirmado ao vivo. | 136,975 MHz |
| **APRS** | Demodula AFSK de 1200 baud (Bell 202), valida HDLC e CRC-16, interpreta pacotes AX.25 e exibe as estações no mapa (posições sem compressão, comprimidas e Mic-E). | 144,390 MHz NFM (Demo), 145,570 MHz no Brasil |
| **AIS** | Recebe os dois canais ao mesmo tempo (GMSK de 9600 baud), verifica o CRC-16 e mostra navios no mapa com nome, velocidade, rumo, tipo e destino, além de estações costeiras e boias. Exporta em NMEA 0183. Testado só com sinal simulado. | 161,975 e 162,025 MHz NFM |
| **POCSAG** | Lê pagers a 512, 1200 e 2400 baud, com correção BCH de até dois bits por palavra: endereço, função e mensagem de texto ou de números. Testado só com sinal simulado. | 439,9875 MHz NFM (Demo e rede de radioamadores DAPNET) |
| **DMR** | Identifica rádio digital DMR (4FSK de 9600 bit/s) sem abrir a voz: código de cor, repetidora ou rádio, número e tipo da rede (Tier III, Capacity Plus, Connect Plus, XPT) com o canal de repouso, se há alguém falando em cada canal, por quanto tempo e com qual cifra, e quantos pacotes de dados de cada tipo passaram. Não mostra os números de quem fala, nem texto ou posição, e não decifra nada. Código de cor e detecção de fala confirmados com um HackRF em redes reais; rede, cifra e dados, só com sinal simulado e mensagens publicadas. | 438,500 MHz NFM (Demo) |
| **P25 / NXDN** | Identifica rádio digital P25 Fase 1 e NXDN (4800 e 9600 bit/s) sem abrir a voz: código de acesso (NAC ou RAN), número da rede e do local, se há alguém falando, por quanto tempo e com qual cifra, e quantos pacotes de dados passaram. Não mostra os números de quem fala, nem mensagens ou posição, e não decifra nada. Código, rede, local e canal de controle do P25 confirmados com um HackRF em redes reais; falas, cifra e dados do P25, e todo o NXDN, só com gravações públicas ou sinal simulado. | 438,200 MHz (P25) e 438,300 MHz (NXDN) NFM (Demo) |
| **RS41** | Recebe radiossondas Vaisala RS41, de balões meteorológicos (GFSK de 4800 baud), corrige erros com Reed-Solomon, verifica o CRC-16 de cada bloco e mostra número de série, posição, altitude, velocidade de subida e trajeto no mapa. Testado só com sinal simulado. | 400 a 406 MHz NFM (403,000 MHz no Demo) |
| **FT8** | Lê dezenas de radioamadores do mundo todo em um só canal de voz, até perto de -20 dB, sem precisar de relógio exato: indicativo, sinal, mensagem e distância, com as estações no mapa. Em 60 gravações reais, leu 90% das mensagens que o WSJT-X leu. Até agora, recebeu uma estação real com um HackRF. | 14,074 MHz USB (Demo), 7,074 MHz à noite e outras faixas |
| **RDS** | Extrai a subportadora de 57 kHz do WFM e decodifica os dados da emissora FM: PI, nome da estação (PS) e RadioText (RT). | 99,500 MHz WFM |
| **CW Morse** | Usa um filtro Goertzel de 700 Hz e um limiar adaptativo, estimando automaticamente a velocidade entre 8 e 35 WPM. | 144,100 MHz CW |
| **ISM 433,92 MHz** | Decodifica telemetria meteorológica OOK/PPM de sensores **Nexus/Rubicson** e **Prologue**: ID, canal, temperatura, umidade e estado da bateria. Exporta em JSON ou CSV. | 433,920 MHz AM |
| **CTCSS / DCS** | Detecta **50 tons CTCSS** (67,0–254,1 Hz) e **104 códigos DCS** (normais e invertidos) em FM de banda estreita, antes do filtro de voz. | 146,520 MHz (88,5 Hz), 438,950 MHz (123,0 Hz) |
| **SSTV** | Detecta automaticamente os códigos VIS e desenha linha a linha imagens **Martin M1/M2**, **Scottie S1/S2**, **Robot 36** e **PD120**. Inclui seleção manual de modo, correção de inclinação e download em PNG. As imagens recebidas ficam guardadas no navegador. | 437,550 MHz NFM (ISS) |
| **Meteor-M LRPT** | Recebe as fotos da Terra enviadas pelo Meteor-M N2-4 (QPSK deslocado, 72 mil símbolos/s), com correção de erros Viterbi e Reed-Solomon. Mostra em cores ou um canal de cada vez, com realce de contraste, giro e download em PNG, e guarda uma imagem por passagem no navegador. Conferido com uma gravação curta do satélite real; ainda não confirmado ao vivo. | 137,900 MHz NFM |
| **NOAA APT** | Demodula a subportadora AM de 2400 Hz e sincroniza com Sync A/B. Alterne entre as paletas preto e branco, falsa cor MSA e infravermelho térmico e baixe a imagem em PNG. A NOAA desligou os satélites APT (15, 18 e 19) em 2025, então ele funciona com o sinal simulado do Modo Demo. | 137,100 MHz NFM alargado (Demo) |

- **Mapa Radar interativo:** alterne entre as visões **Espectro**, **Mapa Radar** e **Dividido**. Os marcadores de aeronaves giram conforme a proa e deixam trilhas de voo; a tabela ao lado mostra altitude, velocidade, proa e distância, e navios e estações APRS aparecem no mesmo mapa.
- **Dois mecanismos de mapa:** um mapa escuro online com **Leaflet** e OpenStreetMap, ou um **radar vetorial offline** integrado que não precisa de internet. Use o botão **Referência** para definir a posição do seu receptor, salva apenas no seu navegador; o padrão é a localização pública do Aeroporto de Ribeirão Preto (SBRP).
- **Alcance por direção:** um gráfico polar, também desenhado no mapa, guarda o avião mais distante recebido em cada direção. Fica só no seu navegador, e a exportação avisa que o formato pode ajudar a localizar a antena.
- **Comparação de antenas:** mede duas antenas alternadamente pelas mensagens ADS-B recebidas e diz se o resultado é confiável ou se pode vir só dos aviões que passaram.
- **Satélites:** próximas passagens da Estação Espacial e de outros satélites sobre a sua posição, com horário, direção e altura. Na passagem, o aplicativo sintoniza, corrige o efeito Doppler e volta ao canal ou ao scanner de antes, sozinho se você permitir. A recepção de um satélite de verdade ainda não foi confirmada.
- **ADS-B em um clique:** o botão **✈ Radar ADS-B** sintoniza 1090 MHz, configura 2 MSPS, aplica ganho alto de recepção, ativa o decodificador e abre o radar (visão dividida em telas maiores).
- **Exportação dos decodificadores:** exporte as mensagens decodificadas em TXT ou JSON.

## Garantia estrita RX-only: segurança e legalidade

O SDR Web é um receptor **100% passivo**.

- Os drivers WebUSB do [HackRF One](js/hackrf.js) e do [RTL-SDR](js/rtlsdr.js) **não contêm comandos de transmissão**. O driver do HackRF implementa somente os modos **OFF (0)** e **RECEIVE (1)** e rejeita qualquer outro modo; testes automatizados verificam essa restrição.
- O decodificador **ISM 433,92 MHz** é restrito à **telemetria meteorológica** (temperatura, umidade, bateria e canal). Rajadas OOK não reconhecidas aparecem apenas como estatísticas agregadas de RF, como largura de pulso e SNR.
- O processamento de sinais acontece localmente no seu navegador. O projeto não tem backend, e só o acesso remoto, opcional, envia a recepção a outro navegador, o de quem você convidar; o mapa online busca os blocos do mapa em provedores externos, enquanto o radar vetorial funciona offline. O cartão Satélites busca as órbitas no CelesTrak, que recebe o número do satélite, mas não a sua posição.
- Os codificadores de sinal existem apenas para gerar os sinais simulados do Modo Demo e para os testes. Eles não transmitem nada.

Use o SDR Web de acordo com a legislação de radiocomunicações e de privacidade do seu país. Algumas frequências e comunicações são restritas ou protegidas; você é responsável por garantir que a recepção, a gravação e o compartilhamento dos sinais sejam legais.

## Como usar

1. Abra o **[SDR Web no GitHub Pages](https://marcelsavegnago.github.io/sdr-web/)**.
2. Conecte seu SDR e clique em **HackRF** ou **RTL-SDR**; depois, selecione o dispositivo na janela USB do navegador. Para experimentar sem dispositivo, clique em **Demo**.
3. Escolha um canal em **Memórias**, clique no espectro ou use o botão **MHz** para digitar uma frequência. Para aeronaves, clique em **✈ Radar ADS-B**.
4. Ajuste o ganho na aba **Rádio** e acompanhe os dados decodificados em **Decodif.** (Decodificadores).
5. Clique em **Parar** para encerrar a recepção ou sair do Modo Demo. Conectar um dispositivo físico também encerra o Modo Demo automaticamente. Em celulares e tablets, os botões de conexão ficam ocultos durante a recepção: toque em **Parar** antes de trocar de rádio.

Você pode instalar o SDR Web como aplicativo pela barra de endereços ou pelo menu do navegador.

### Requisitos de navegador e sistema

- **Recepção com hardware:** use **Google Chrome, Microsoft Edge ou Brave** via HTTPS (ou `localhost`), pois o WebUSB exige um contexto seguro e um navegador compatível. No Brave, pode ser necessário permitir o WebUSB nas configurações do site.
- **Modo Demo:** funciona em qualquer navegador moderno, mesmo sem WebUSB.
- **Android:** use o Chrome com um adaptador USB-OTG. Um adaptador com alimentação externa pode ajudar se o celular não fornecer energia suficiente ao SDR.
- **Windows:** instale o driver **WinUSB** para o seu dispositivo com o [Zadig](https://zadig.akeo.ie/).

### Permissões USB no Linux

Feche qualquer outro programa que esteja usando o rádio (por exemplo, GQRX, SDR++, dump1090, `rtl_433`, `hackrf_transfer` ou um serviço de monitoramento em segundo plano) antes de conectá-lo pelo navegador. Apenas um aplicativo pode usar o dispositivo por vez.

Se o dispositivo não aparecer ou o navegador informar um erro de permissão, adicione as regras udev:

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

Em seguida, desconecte e reconecte o dispositivo. A maioria das distribuições Linux também instala essas regras com os pacotes `hackrf` e `rtl-sdr`. Se um RTL-SDR continuar ocupado, o driver DVB-T do kernel (`dvb_usb_rtl28xxu`) pode estar usando o dispositivo; descarregar esse módulo permite que o navegador acesse o receptor.

### Ganhos recomendados para o HackRF

| Uso | Amplificador de RF | LNA | VGA |
| --- | --- | --- | --- |
| **VHF/UHF, FM comercial, Scanner** | OFF | 24 dB | 20–30 dB |
| **ADS-B 1090 MHz** | ON | 40 dB | 36–42 dB (o botão Radar ADS-B usa 40 dB) |

- Comece com ganhos baixos e aumente aos poucos. Se o indicador **CLIP** ficar acima de 0%, reduza o ganho.
- Ao ativar o ADS-B, o ganho de recepção aumenta e não é restaurado depois. **Reduza o ganho novamente** ao voltar para VHF/UHF.
- Para ADS-B, use uma antena de 1090 MHz ou de banda larga com boa visão do céu, de preferência perto de uma janela.
- Em ambientes com muito ruído, aumente o **Limiar SNR** do Scanner para 18–20 dB.

## Atalhos de teclado

| Tecla | Ação |
| --- | --- |
| <kbd>1</kbd> – <kbd>6</kbd> | Selecionar WFM, NFM, AM, USB, LSB ou CW |
| <kbd>←</kbd> / <kbd>→</kbd> | Sintonia fina para baixo / cima, conforme o passo do modo atual |
| <kbd>+</kbd> / <kbd>-</kbd> | Aumentar / diminuir o zoom do espectro |
| <kbd>M</kbd> | Silenciar / ativar o áudio |
| <kbd>R</kbd> | Iniciar / parar a gravação WAV |
| <kbd>Espaço</kbd> | Pausar / retomar o áudio |

Com o foco em um dígito da frequência (chegue com <kbd>Tab</kbd>), <kbd>↑</kbd> / <kbd>↓</kbd> mudam o dígito e <kbd>←</kbd> / <kbd>→</kbd> passam ao vizinho.

Os atalhos são ignorados enquanto você digita em um campo ou usa uma lista de seleção, e os atalhos do navegador (com <kbd>Ctrl</kbd>, <kbd>Alt</kbd> ou <kbd>Cmd</kbd>) continuam funcionando.

| Mouse ou toque | Ação |
| --- | --- |
| Clicar ou arrastar no espectro ou no waterfall | Sintonizar a frequência |
| Arrastar as bordas do filtro | Alterar a largura de banda do canal |
| Arrastar a linha amarela verticalmente | Ajustar o squelch (no modo manual) |
| Roda do mouse ou pinça com dois dedos | Zoom entre 1× e 16× |
| <kbd>Shift</kbd> + arrastar, ou arrastar a régua de frequência | Deslocar o espectro |
| Clicar na metade superior ou inferior de um dígito do VFO, ou rolar sobre ele | Aumentar ou diminuir esse dígito |

## Arquitetura do projeto

O SDR Web é um site estático feito com **ES Modules puros**. Não há dependências npm, empacotadores nem etapas de build; o Leaflet, usado pelo mapa online opcional, e os cálculos de órbita do satellite.js estão incluídos em [`vendor/`](vendor/).

```text
HackRF One / RTL-SDR (WebUSB) ─┐
                               ├─► Amostras I/Q ─► Web Worker DSP ─► Espectro e waterfall
Gerador de sinais Demo ────────┘                   • Remoção de DC   Áudio e WAV
                                                   • FFT             Decodificadores ─► Mapa Radar
                                                   • Demodulação     Imagens
```

```text
sdr-web/
├── index.html            # Interface do aplicativo
├── styles.css            # Estilos responsivos
├── manifest.webmanifest  # Manifesto do PWA
├── sw.js                 # Service worker (rede primeiro, cache como reserva)
├── icons/                # Ícone do aplicativo
├── js/                   # Drivers, DSP, decodificadores e módulos da interface
├── tests/                # Testes automatizados (executor de testes do Node.js)
└── docs/screenshots/     # Capturas de tela do README
```

| Módulo | Responsabilidade |
| --- | --- |
| [`js/app.js`](js/app.js) | Controlador principal: conexões, sintonia e integração entre módulos |
| `js/ui-*.js` | Painéis da interface: memórias, Scanner, radar, decodificadores, sensores, imagens e gravações |
| [`js/state.js`](js/state.js), [`js/dom.js`](js/dom.js) | Estado compartilhado da interface e utilitários do DOM |
| [`js/i18n.js`](js/i18n.js), [`js/i18n-dom.js`](js/i18n-dom.js), [`js/lang/`](js/lang) | Idiomas da interface: detecção, seletor e dicionários |
| [`js/tuning.js`](js/tuning.js) | Decide a frequência central do hardware e o deslocamento digital |
| [`js/usb-stream.js`](js/usb-stream.js) | Leitura USB contínua com várias transferências na fila |
| [`js/hackrf.js`](js/hackrf.js) | Driver WebUSB somente recepção do HackRF One |
| [`js/rtlsdr.js`](js/rtlsdr.js) | Driver WebUSB somente recepção do RTL-SDR (RTL2832U + R820T/R820T2) |
| [`js/demo.js`](js/demo.js) | Gerador de sinais I/Q sintéticos do Modo Demo |
| [`js/dsp-worker.js`](js/dsp-worker.js) | Ponto de entrada do Web Worker e troca de mensagens |
| [`js/dsp.js`](js/dsp.js) | FFT, filtragem, remoção de DC, demodulação, resampling e encaminhamento aos decodificadores |
| [`js/spectrum.js`](js/spectrum.js) | Renderizador HiDPI de espectro e waterfall, zoom, deslocamento e paletas |
| [`js/audio.js`](js/audio.js) | Reprodução via Web Audio com buffer circular (AudioWorklet, com ScriptProcessor como alternativa) |
| [`js/noise.js`](js/noise.js) | Tratamento de ruído para escuta: redução, apitos e estalos |
| [`js/stereo.js`](js/stereo.js) | Decodificação de FM estéreo |
| [`js/wav.js`](js/wav.js) | Codificação e gravação WAV PCM de 16 bits com metadados `LIST/INFO` |
| [`js/memories.js`](js/memories.js) | Banco persistente de memórias, predefinições e importação e exportação JSON/CSV |
| [`js/scanner.js`](js/scanner.js) | Scanner de memórias e de faixa, confirmação por SNR, pausas temporárias e histórico de sinais |
| [`js/hunter.js`](js/hunter.js) | Caçador: lugares a visitar, escolha dos sinais e descobertas |
| [`js/sweep.js`](js/sweep.js) | Varredura de faixa: análise do espectro de cada trecho, lista de sinais e provável interferência |
| [`js/decoders.js`](js/decoders.js) | Decodificadores de CW Morse, APRS/AX.25 e RDS de FM |
| [`js/aprs-position.js`](js/aprs-position.js) | Formatos de posição do APRS |
| [`js/adsb.js`](js/adsb.js) | Decodificador ADS-B Mode-S, decodificação de posição e acompanhamento de aeronaves |
| [`js/acars.js`](js/acars.js) | Demodulador ACARS MSK e interpretador de mensagens |
| [`js/vdl2.js`](js/vdl2.js) | Decodificador de VDL Modo 2 (aviação) |
| [`js/ais.js`](js/ais.js) | Receptor AIS, interpretador de mensagens e acompanhamento de navios |
| [`js/pocsag.js`](js/pocsag.js) | Decodificador de pagers POCSAG |
| [`js/dmr.js`](js/dmr.js) | Identificador de DMR, sem voz |
| [`js/dmr-names.js`](js/dmr-names.js) | Nomes das redes DMR |
| [`js/p25.js`](js/p25.js) | Identificador de P25 Fase 1, sem voz |
| [`js/nxdn.js`](js/nxdn.js) | Identificador de NXDN, sem voz |
| [`js/four-level.js`](js/four-level.js) | O que DMR, P25 e NXDN têm em comum: filtros, contagem de falas e sinais de teste |
| [`js/digital-names.js`](js/digital-names.js) | Nomes do que os identificadores de rádio digital encontram |
| [`js/ui-digital.js`](js/ui-digital.js) | Cartões de P25 e NXDN |
| [`js/rs41.js`](js/rs41.js) | Decodificador e acompanhamento de radiossondas RS41 |
| [`js/reed-solomon.js`](js/reed-solomon.js) | Correção de erros Reed-Solomon, usada por RS41, VDL2, Meteor-M, DMR e P25 |
| [`js/ft8.js`](js/ft8.js) | Receptor FT8 e acompanhamento das estações |
| [`js/ft8-message.js`](js/ft8-message.js) | Mensagens, CRC e código corretor de erros do FT8 |
| [`js/fsk.js`](js/fsk.js) | Procura do início das transmissões, usada por AIS, POCSAG, DMR, P25 e NXDN |
| [`js/map.js`](js/map.js) | Radar vetorial offline e mapa escuro com Leaflet |
| [`vendor/leaflet/`](vendor/leaflet/) | Leaflet 1.9.4 sem alterações, com a própria [licença BSD de 2 cláusulas](vendor/leaflet/LICENSE) |
| [`js/radar-ref.js`](js/radar-ref.js) | Posição de referência do radar |
| [`js/coverage.js`](js/coverage.js) | Alcance por direção, em cada lugar |
| [`js/antenna-compare.js`](js/antenna-compare.js) | Estatística da comparação de antenas |
| [`js/settings.js`](js/settings.js) | Ajustes e último canal, guardados no navegador |
| [`js/version.js`](js/version.js) | Número da versão do aplicativo |
| [`js/recordings.js`](js/recordings.js) | Lista de gravações e limite de espaço |
| [`js/event-log.js`](js/event-log.js) | Registro pesquisável de eventos e exportação em CSV |
| [`js/channels.js`](js/channels.js) | Recepção de vários canais ao mesmo tempo |
| [`js/wake-lock.js`](js/wake-lock.js) | Mantém o computador acordado durante a recepção |
| [`js/remote-protocol.js`](js/remote-protocol.js) | Acesso remoto: códigos de convite, mensagens e validação |
| [`js/remote-link.js`](js/remote-link.js) | Acesso remoto: conexão WebRTC |
| [`js/ui-remote.js`](js/ui-remote.js) | Acesso remoto: telas de quem compartilha e de quem ouve |
| [`js/reconnect.js`](js/reconnect.js) | Reconexão automática do rádio |
| [`js/recording-store.js`](js/recording-store.js) | Gravações guardadas no disco pelo navegador (IndexedDB) |
| [`js/sigmf.js`](js/sigmf.js), [`js/iq-recorder.js`](js/iq-recorder.js), [`js/replay.js`](js/replay.js) | Capturas I/Q: formato do arquivo, gravação e reprodução |
| [`js/diagnostics.js`](js/diagnostics.js) | Contagem de amostras perdidas |
| [`js/ppm.js`](js/ppm.js) | Correção de frequência e sua medição |
| [`js/ism433.js`](js/ism433.js) | Decodificador de sensores meteorológicos Nexus/Rubicson e Prologue |
| [`js/ctcss.js`](js/ctcss.js) | Detector de sinalização subaudível CTCSS e DCS |
| [`js/sstv.js`](js/sstv.js) | Decodificador SSTV e gerador de imagem simulada |
| [`js/lrpt.js`](js/lrpt.js) | Decodificador LRPT do Meteor-M e sinal de satélite simulado |
| [`js/noaa.js`](js/noaa.js) | Decodificador NOAA APT, paletas de cores e sinal de satélite simulado |
| [`js/satellites.js`](js/satellites.js) | Lista de satélites, órbitas, passagens, efeito Doppler e sintonia automática |
| [`vendor/satellite.js/`](vendor/satellite.js/) | As partes usadas do satellite.js 7.2.0, com a própria [licença MIT](vendor/satellite.js/LICENSE.md) |

## Rodando localmente e testes

Sirva o repositório com qualquer servidor HTTP estático. Abrir o `index.html` diretamente como arquivo não funciona, porque os navegadores restringem ES Modules e Web Workers em URLs `file://`.

```bash
git clone https://github.com/marcelsavegnago/sdr-web.git
cd sdr-web
python3 -m http.server 8000
```

Depois, abra `http://localhost:8000`. Você pode publicar os mesmos arquivos em qualquer hospedagem estática com HTTPS.

Execute os testes automatizados com Node.js (sem instalar dependências):

```bash
node --test tests/*.test.mjs
```

Para testar os decodificadores com sinais reais, coloque capturas em [`tests/captures/`](tests/captures/README.md).

Esses testes cobrem DSP e demodulação, os drivers somente recepção, memórias, Scanner, gravação WAV e todos os decodificadores. Os testes de navegador exercitam a interface no Modo Demo e precisam do Playwright:

```bash
npm install --no-save playwright
npx playwright install chromium
node --test tests/e2e/app.e2e.mjs
```

O GitHub Actions roda os dois em cada pull request e em cada push na `main`.

Se alterar arquivos do aplicativo para publicação, aumente em 1 a versão em [`js/version.js`](js/version.js) e em `CACHE_NAME`, no [`sw.js`](sw.js), para que os PWAs instalados substituam os caches antigos. Descreva a mudança no topo do [`CHANGELOG.md`](CHANGELOG.md): ao chegar à `main`, ela vira uma versão publicada no GitHub.

## Contribuindo

Relatos de problemas, testes com rádio e pull requests são bem-vindos: veja o [guia para contribuir](CONTRIBUTING.pt-BR.md) ou [abra um relato](https://github.com/marcelsavegnago/sdr-web/issues/new/choose). RTL-SDR, AIS e POCSAG ainda precisam de testes com aparelhos e sinais reais. Mantenha o projeto somente recepção, sem dependências e sem etapa de build, e execute os testes antes de enviar alterações. Remova dados pessoais de localização de gravações, exportações ou capturas de tela antes de anexá-los a uma issue pública.

Para adicionar um idioma, copie [`js/lang/en.js`](js/lang/en.js), traduza os valores (as chaves são os textos em português do código) e registre o arquivo em `LANGUAGES`, em [`js/i18n.js`](js/i18n.js), e em [`sw.js`](sw.js). O comando `node --test tests/i18n.test.mjs` lista o que faltar.

## Licença

Distribuído sob a [Licença MIT](LICENSE). Copyright (c) 2026 Marcel Savegnago.

O mapa online opcional usa o [Leaflet](https://leafletjs.com/) e dados de mapa dos colaboradores do [OpenStreetMap](https://www.openstreetmap.org/copyright), com blocos do [servidor padrão do OpenStreetMap](https://operations.osmfoundation.org/policies/tiles/).

As passagens de satélites usam o [satellite.js](https://github.com/shashwatak/satellite-js) e as órbitas do [CelesTrak](https://celestrak.org/).
