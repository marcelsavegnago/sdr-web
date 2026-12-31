# Manual do SDR Web

Este manual é para quem nunca usou o SDR Web. Ele vai da instalação até a primeira emissora, os aviões no mapa e as gravações. Não é preciso saber programar.

O SDR Web é gratuito, de código aberto (licença MIT) e **só recebe**: ele não transmite nada. A versão que você está usando aparece na aba **Ajuda** do aplicativo, e o que mudou em cada uma está nas [notas de versão](CHANGELOG.md).

- [1. O que você precisa](#1-o-que-você-precisa)
- [2. Experimente sem rádio](#2-experimente-sem-rádio)
- [3. Prepare o rádio](#3-prepare-o-rádio)
- [4. Ouça a primeira emissora](#4-ouça-a-primeira-emissora)
- [5. Conheça a tela](#5-conheça-a-tela)
- [6. Sintonize e ajuste o som](#6-sintonize-e-ajuste-o-som)
- [7. O que dá para receber](#7-o-que-dá-para-receber)
- [8. Aviões no mapa (ADS-B)](#8-aviões-no-mapa-ads-b)
- [9. Memórias e scanner](#9-memórias-e-scanner)
- [10. Vigiar vários canais](#10-vigiar-vários-canais)
- [11. Gravações](#11-gravações)
- [12. Registro](#12-registro)
- [13. Deixar recebendo por muito tempo](#13-deixar-recebendo-por-muito-tempo)
- [14. Problemas comuns](#14-problemas-comuns)
- [15. Instalar, atualizar e usar sem internet](#15-instalar-atualizar-e-usar-sem-internet)
- [16. Privacidade e lei](#16-privacidade-e-lei)
- [17. Pedir ajuda](#17-pedir-ajuda)

## 1. O que você precisa

**Um navegador compatível.** Para usar um rádio: Google Chrome, Microsoft Edge ou Brave, no computador ou no Android. Firefox e Safari, e qualquer navegador no iPhone e no iPad, não acessam rádios USB, mas abrem o modo Demo.

**Um receptor SDR**, que é um rádio USB controlado pelo computador:

| Receptor | Faixa | Situação |
| --- | --- | --- |
| HackRF One | 1 MHz a 6 GHz | Funciona, testado com o aparelho real |
| RTL-SDR com sintonizador R820T ou R820T2 (como o RTL-SDR Blog V3) | 24 MHz a 1,766 GHz | Funciona nos testes simulados. Falta confirmar com aparelhos reais: conte como foi com o seu |
| RTL-SDR Blog V4 e V4L | | **Ainda não funciona** |

**Uma antena.** A que vem com o receptor serve para começar. Para uma antena vertical simples, o comprimento aproximado em centímetros é 7500 dividido pela frequência em MHz: 75 cm para emissoras de FM, 60 cm para a aviação, 17 cm para sensores de 433 MHz e 7 cm para ADS-B. Perto de uma janela ou ao ar livre, quase tudo melhora.

## 2. Experimente sem rádio

1. Abra **<https://marcelsavegnago.github.io/sdr-web/>**.
2. Clique em **Demo**, no alto da tela.
3. Você deve ouvir um som de teste e ver o espectro se mexer. O indicador no alto mostra **Demo**.
4. Clique em **Parar** para sair.

Os sinais do Demo são simulados pelo próprio aplicativo. Servem para conhecer a tela e conferir se o som do computador funciona.

## 3. Prepare o rádio

Feche antes qualquer programa que use o rádio (SDR#, SDR++, GQRX, dump1090, rtl_433). Só um programa pode usá-lo por vez.

### Windows

O navegador só enxerga o rádio com o driver **WinUSB**.

- **HackRF One:** conecte e tente a [seção 4](#4-ouça-a-primeira-emissora). Se ele não aparecer na lista do navegador, ou der erro de acesso, siga os passos abaixo.
- **RTL-SDR:** faça os passos abaixo uma vez.

1. Conecte o rádio e espere o Windows terminar de reconhecê-lo.
2. Baixe o [Zadig](https://zadig.akeo.ie/) e abra como administrador.
3. No menu **Options**, marque **List All Devices**.
4. Na lista, escolha o rádio: **Bulk-In, Interface (Interface 0)** no RTL-SDR, ou **HackRF One**.
5. Confira o **USB ID**: `0BDA 2838` ou `0BDA 2832` no RTL-SDR, `1D50 6089` no HackRF One. **Se for outro, pare.** Trocar o driver errado pode desativar o teclado ou o mouse.
6. À direita da seta, deixe **WinUSB** e clique em **Replace Driver** (ou **Install Driver**).
7. Desconecte e conecte o rádio de novo.

### Linux

Dê ao seu usuário permissão para usar o rádio. Cole no terminal:

```bash
sudo tee /etc/udev/rules.d/70-sdr-web.rules >/dev/null <<'REGRAS'
SUBSYSTEM=="usb", ATTR{idVendor}=="1d50", ATTR{idProduct}=="6089", MODE="0660", TAG+="uaccess"
SUBSYSTEM=="usb", ATTR{idVendor}=="0bda", ATTR{idProduct}=="2838", MODE="0660", TAG+="uaccess"
SUBSYSTEM=="usb", ATTR{idVendor}=="0bda", ATTR{idProduct}=="2832", MODE="0660", TAG+="uaccess"
REGRAS
sudo udevadm control --reload-rules
sudo udevadm trigger
```

Desconecte e conecte o rádio.

Se um RTL-SDR continuar ocupado, o Linux pode tê-lo tomado como receptor de TV. Este comando o libera até o próximo reinício: `sudo modprobe -r dvb_usb_rtl28xxu`.

### macOS

Em geral, basta conectar o rádio.

### Android

Use o Chrome e um adaptador USB-OTG. Se o rádio desligar sozinho ou não aparecer, use um adaptador com alimentação própria: o celular pode não fornecer energia suficiente.

## 4. Ouça a primeira emissora

1. Conecte a antena e o rádio.
2. Abra o SDR Web e clique em **HackRF** ou **RTL-SDR**.
3. O navegador mostra uma lista. Escolha o rádio e clique em **Conectar**. O indicador no alto passa a mostrar o nome do rádio.
4. Clique em **MHz**, digite a frequência de uma emissora FM forte da sua cidade, como `99.5`, e clique em **Ir**.
5. Na aba **Rádio**, escolha o modo **WFM**.
6. Se ouvir só chiado, ajuste o ganho, na mesma aba:
   - **HackRF:** comece com LNA 24 dB, VGA 20 dB e pré-amplificador desligado.
   - **RTL-SDR:** deixe o **Ganho automático** ligado.
7. Olhe o indicador **CLIP**. Se ele passar de 0%, há sinal demais: diminua o ganho.

Em emissoras que transmitem RDS, o nome aparece no alto da tela em alguns segundos. Nem todas transmitem.

Para encerrar, clique em **Parar**. Para trocar de rádio, também pare primeiro.

## 5. Conheça a tela

![Tela do SDR Web no modo Demo, com sete partes numeradas](docs/manual/tela.jpg)

1. **Conexão:** estado do rádio. Os botões HackRF, RTL-SDR e Demo ficam à direita; em janelas menores, eles somem durante a recepção, até você clicar em **Parar**.
2. **Frequência:** clique na metade de cima ou de baixo de um dígito para mudá-lo, ou em **MHz** para digitar.
3. **Medidores:** força do sinal, **SNR** (quanto o sinal está acima do ruído), **SQ** (squelch aberto ou fechado), **CLIP** (excesso de sinal) e **PERDAS** (falhas na recepção).
4. **Visualização:** espectro, mapa ou os dois, e o atalho **✈ Radar ADS-B**.
5. **Espectro:** cada pico é um sinal. A faixa destacada é o que você ouve. Clique em um pico para sintonizá-lo.
6. **Waterfall:** o histórico do espectro. O mais recente fica em cima, e sinais contínuos viram linhas verticais.
7. **Painel:** as abas com todos os controles. O botão **☰** abre e recolhe o painel.

As abas:

| Aba | Para quê |
| --- | --- |
| **Rádio** | Modo, ganho, squelch, filtros de som, volume e diagnóstico |
| **Memórias** | Canais salvos |
| **Caçador** | Deixar o rádio procurar e identificar sinais sozinho |
| **Scanner** | Procurar sinais automaticamente e varrer uma faixa inteira |
| **Decodif.** | Textos, sensores e imagens decodificados |
| **REC** | Gravações de áudio e de sinal bruto |
| **Registro** | Histórico do que foi recebido |
| **Visual** | Idioma, cores e níveis do espectro |
| **Ajuda** | Atalhos, versão e links |

O aplicativo está em português, inglês e espanhol, e abre no idioma do navegador. Para usar outro, escolha em **Idioma**, na aba **Visual**.

## 6. Sintonize e ajuste o som

**Escolha o modo certo.** No modo errado, um sinal bom soa como ruído.

| Modo | Uso |
| --- | --- |
| **WFM** | Emissoras de FM |
| **NFM** | Radioamador em VHF e UHF, APRS e a maioria dos rádios portáteis |
| **AM** | Aviação, ondas médias e curtas |
| **USB / LSB** | Voz de radioamador em SSB. Por costume, LSB abaixo de 10 MHz e USB acima |
| **CW** | Código Morse |

**Squelch** silencia o chiado quando não há sinal. No automático, abre quando o sinal fica acima do ruído. Se cortar um sinal fraco, desmarque **Automático** e baixe o nível. Em USB, LSB e CW, o automático fica sempre aberto.

**Ganho** alto demais atrapalha tanto quanto baixo demais: sinais fortes se espalham e aparecem onde não existem. Aumente aos poucos e pare quando o ruído subir junto com o sinal.

**Largura de banda** é quanto do espectro você ouve. Arraste as bordas da faixa destacada ou use o controle na aba Rádio.

**Sinal fraco ou com interferência:** experimente, na aba Rádio, **Redução de ruído** (chiado), **Filtro de apitos** (tom fixo) e **Filtro de estalos** (pulsos de motores e fontes).

**Frequência deslocada:** se as emissoras aparecem fora do lugar, sintonize em WFM a frequência exata de uma FM forte e clique em **Medir com uma FM**, em *Correção de frequência*. Repita em outra emissora para conferir, porque elas também têm erro próprio.

**Alimentar a antena (só no HackRF):** ligue apenas se a sua antena ou o seu amplificador pedir 3,3 V pelo cabo e usar até 50 mA. Em outros equipamentos, isso pode causar danos.

Os ajustes de som, o visual e o último canal ficam salvos no navegador. Os ganhos e a taxa de amostragem voltam ao padrão quando a página é recarregada.

## 7. O que dá para receber

| Sinal | Frequência | Modo | Onde ver |
| --- | --- | --- | --- |
| Emissoras FM (nome por RDS) | 87,7 a 108 MHz | WFM | Alto da tela e Decodif. |
| Voz da aviação | 118 a 137 MHz | AM | Som |
| Mensagens de aviões (ACARS) | 131,550 MHz | AM | Decodif. |
| Mensagens digitais de aviões (VDL2) | 136,975 MHz | AM | Decodif. |
| Posição de aviões (ADS-B) | 1090 MHz | Botão **✈ Radar ADS-B** | Mapa |
| Estações APRS no Brasil | 145,570 MHz | NFM | Mapa e Decodif. |
| Navios (AIS) | 161,975 MHz (162,025 MHz vem junto) | NFM | Mapa e Decodif. |
| Pagers (POCSAG) | Varia. No Brasil, foram reservados canais em 929 e 931 MHz | NFM | Decodif. |
| Rádio digital de empresas e serviços (DMR), sem a voz | Varia, em VHF e UHF | NFM | Decodif. |
| Rádio digital P25 e NXDN, sem a voz | Varia, em VHF e UHF | NFM | Decodif. |
| Balões meteorológicos (radiossondas RS41) | 400 a 406 MHz, varia | NFM | Mapa e Decodif. |
| Radioamadores do mundo todo (FT8) | 14,074 MHz de dia, 7,074 MHz à noite e outras | USB | Mapa e Decodif. |
| Imagens da Estação Espacial (SSTV) | 437,550 MHz | NFM | Decodif., cartão **Satélites** |
| Fotos da Terra (Meteor-M N2-4) | 137,900 MHz | NFM | Decodif., cartões **Satélites** e **Meteor-M** |
| Voz por satélite (radioamadores) | 435 a 438 MHz | NFM | Decodif., cartão **Satélites** |
| Radioamador VHF e UHF | 144 a 148 e 430 a 440 MHz | NFM | Som |
| Sensores de temperatura Nexus/Rubicson e Prologue | 433,920 MHz | AM | Decodif. |

Alguns sinais são raros. A Estação Espacial só envia imagens em [eventos anunciados](https://www.ariss.org/upcoming-sstv-events.html) e enquanto passa sobre você. ACARS costuma exigir um aeroporto ou uma rota por perto. Os satélites NOAA APT foram desligados em 2025, então esse decodificador só funciona no Demo.

**Navios (AIS):** na aba **Decodif.**, no cartão **AIS (navios)**, clique em **Sintonizar** e depois em **Mapa**. Só funciona perto do mar ou de rios com navegação comercial, em geral a algumas dezenas de quilômetros. Navios em movimento aparecem em segundos, mas o nome pode demorar até seis minutos. Não use para navegar.

**Pagers (POCSAG):** poucos lugares ainda usam, principalmente hospitais e empresas. As mensagens podem ser particulares: leia a [seção 16](#16-privacidade-e-lei). O Registro guarda só o endereço, sem o texto. Radioamadores têm uma rede própria em 439,9875 MHz, a DAPNET, mais comum na Europa.

**Rádio digital (DMR):** usado por empresas, serviços e radioamadores. No alto-falante, soa como um zumbido áspero. Quando você achar um sinal assim, deixe em NFM, com 12,5 kHz de largura, e abra a aba **Decodif.**, no cartão **DMR (rádio digital)**:

- **Cor:** o código de cor, um número de 0 a 15 que separa sistemas na mesma frequência.
- **Rede:** o número da rede, o tipo (Tier III, Capacity Plus, Linked Capacity Plus, Connect Plus ou XPT) e o fabricante. Só alguns sistemas anunciam isso. Na maioria das repetidoras aparece **não informada**, e isso é normal.
- **Origem:** se o sinal vem de uma repetidora ou direto de um rádio.
- **Canal 1** e **Canal 2:** o DMR leva duas conversas na mesma frequência, alternando entre elas. Cada linha diz se o canal está livre, com dados ou com alguém falando. Se a fala for cifrada, aparece **cifrada**, com o tipo (como ARC4 ou AES-256) quando a transmissão informa. O SDR Web não decifra.
- **Canal de repouso da rede:** nas redes Capacity Plus, é o canal onde os rádios esperam a próxima chamada. O número é o que a própria rede usa, não uma frequência. Nas redes XPT aparece a **repetidora livre**.
- **Pacotes de dados:** quantos passaram, por tipo: mensagens de texto, localização, registro de rádios, avisos curtos e outros. O SDR Web não abre o texto nem a posição. Pacotes cifrados ou de formato próprio do fabricante entram em **outros ou não identificados**.

A lista embaixo mostra as falas mais recentes, com a duração, e acima dela fica o total de cada canal desde a última limpeza. O SDR Web não abre a voz nem guarda os números de quem fala: veja a [seção 16](#16-privacidade-e-lei). Se o cartão não reconhecer o sinal, centralize melhor a sintonia ou aumente o ganho; ele também pode ser de outro sistema digital, como P25 ou NXDN, que têm cartões próprios. Para experimentar, use 438,500 MHz no Demo. O código de cor e a detecção de fala já funcionaram com redes reais, em um HackRF. Falta confirmar com sinal real o número e o tipo da rede, o aviso de cifra e os pacotes de dados: conte se apareceram no seu.

**Rádio digital (P25 e NXDN):** outros dois sistemas digitais. O P25 é comum em órgãos públicos e segurança; o NXDN, em empresas. No alto-falante, também soam como um zumbido áspero. Deixe em NFM, com 12,5 kHz de largura, e o SDR Web descobre sozinho qual deles é. Os cartões **P25 (rádio digital)** e **NXDN (rádio digital)** funcionam como o do DMR:

- **NAC** (P25) ou **RAN** (NXDN): o código de acesso, que separa redes na mesma frequência.
- **Rede** e **Local:** o número da rede e o da estação que você está ouvindo, quando ela se anuncia. No P25, a rede aparece como `ABCDE.123` e o local como `1-4`. Se aparecer **não informada**, espere alguns segundos: nem toda rede se anuncia.
- **Agora:** se o canal está livre, com dados, com alguém falando ou se é o **controle da rede**, um canal que fica sempre no ar e organiza os outros. Se a fala for cifrada, o cartão avisa e mostra o tipo quando a transmissão informa.

Redes P25 mais novas usam também a Fase 2, que o SDR Web não lê: nesse caso, o cartão avisa, mas as falas não aparecem. Também ficam de fora as redes NXDN do Tipo D (como parte das IDAS, da Icom). Para experimentar, use 438,200 MHz (P25) e 438,300 MHz (NXDN) no Demo. No P25, o código, a rede, o local e o canal de controle já funcionaram com redes reais, em um HackRF; faltam as falas, a cifra e os dados. O NXDN só leu gravações públicas. Conte se funcionaram com o seu rádio.

**Aviação digital (VDL2):** é a rede que vem substituindo o ACARS. Na aba **Decodif.**, no cartão **VDL2 (aviação, 136 MHz)**, clique em **Sintonizar**. O canal de 136,975 MHz é o mesmo no mundo todo; os outros mudam de país para país, por isso o SDR Web procura sozinho em todos os canais de 136,600 a 136,975 MHz que couberem na faixa recebida, e o cartão mostra em quais chegou alguma coisa. Se aparecer **Percebidas, mas sem leitura**, o sinal chega, mas fraco ou com interferência: mude a antena de lugar ou ajuste o ganho. Se continuar **nenhuma transmissão VDL2 percebida**, o rádio não captou nenhum sinal desse tipo forte o bastante para ser reconhecido. Cada transmissão dura uma fração de segundo e, no alto-falante, soa como um chiado curto. A antena pode ser a mesma da faixa aérea; perto de um aeroporto, ou com aviões à vista, a chance é maior. Muitas mensagens são só dados da rede, sem texto. O decodificador já leu uma gravação pública de tráfego real, mas ainda falta confirmar ao vivo: conte se funcionou com o seu rádio.

**Balões meteorológicos (RS41):** estações de meteorologia soltam balões com uma radiossonda, que transmite posição e altitude uma vez por segundo. No Brasil, as sondagens são feitas para 0 h e 12 h UTC (21 h e 9 h de Brasília), e o balão costuma subir um pouco antes. Nem toda estação lança nos dois horários, e só o modelo RS41 é decodificado.

1. Na aba **Decodif.**, no cartão **RS41 (radiossondas)**, clique em **Sintonizar**.
2. Procure no waterfall uma linha contínua e estreita entre 400 e 406 MHz e clique nela, em NFM.
3. Clique em **Mapa** quando a sonda aparecer na lista.

Quanto mais alto o balão, mais longe ele é ouvido. Uma antena para 400 MHz, em lugar aberto, ajuda muito. A altitude é a do GPS, que pode diferir alguns metros da altitude acima do mar.

**Radioamadores do mundo todo (FT8):** modo digital feito para sinais fracos. Cada estação transmite por cerca de 13 segundos, em períodos de 15, uma mensagem curta como `CQ PY2ABC GG66`: "chamada geral, aqui é PY2ABC, no quadrado GG66". Dezenas delas cabem no mesmo canal, e o SDR Web lê todas juntas.

1. Na aba **Decodif.**, no cartão **FT8 (radioamadores)**, escolha a frequência e clique em **Sintonizar**. De dia, comece por 14,074 MHz; à noite, por 7,074 MHz. No som, o FT8 são apitos, não voz, e o programa lê estações fracas demais para o ouvido.
2. Espere até 30 segundos. Depois, as mensagens chegam a cada 15 segundos, com a força do sinal em dB. Números negativos são normais: o FT8 é lido até perto de -20 dB.
3. Clique em **Mapa** para ver de onde vêm. Cada estação aparece no centro do quadrado que informou, que tem cerca de 100 por 200 km. Quem ainda não informou o seu quadrado fica só na lista.

As distâncias contam a partir da **Referência** do mapa (veja a [seção 8](#8-aviões-no-mapa-ads-b)). Em **Proa**, a tabela mostra a direção da estação.

- **Antena:** precisa ser para ondas curtas. Um fio de uns 10 metros, esticado do lado de fora ou junto a uma janela, já serve para tentar. Antenas de VHF, UHF ou de aviões recebem muito pouco. Em 50,313 MHz, uma telescópica longa serve, mas essa faixa só abre de vez em quando.
- **Receptor:** o HackRF alcança todas as frequências da lista. Um RTL-SDR com R820T só recebe a partir de 24 MHz: use 24,915, 28,074 ou 50,313 MHz.
- **Nada aparece?** Confira o modo USB, afaste o fio de carregadores e computadores e tente outra faixa ou outro horário.

**Satélites:** eles só são ouvidos enquanto passam sobre você, por até uns 10 minutos.

1. Na aba **Decodif.**, no cartão **Satélites**, clique em **Mudar posição** e informe onde você está. Basta a cidade.
2. Clique em **Calcular passagens**. A lista mostra o horário, o caminho no céu (por exemplo, SO → S → L) e a altura máxima: 90° é bem acima da sua cabeça, e abaixo de 20° prédios e morros costumam atrapalhar.
3. Durante a passagem, clique em **Acompanhar**. O aplicativo sintoniza e corrige a frequência, que muda com o movimento. Para deixar por conta dele, marque **Sintonizar sozinho em cada passagem**: no fim, ele volta ao canal ou ao scanner de antes. Se você mexer na sintonia, ele para de acompanhar. O computador precisa ficar ligado, com a página aberta e o rádio conectado.
4. As imagens recebidas ficam no cartão **SSTV**. Clique em uma para baixar.

Em **Satélites e canais**, escolha o que acompanhar. A antena precisa ver o céu: use a janela voltada para o caminho do satélite, ou um lugar aberto. Uma antena telescópica rende mais com cerca de 17 cm para 437 MHz, 49 cm para 145 MHz e 52 cm para 137,9 MHz. Se a frequência do seu rádio for deslocada, corrija antes com **Medir com uma FM** ([seção 6](#6-sintonize-e-ajuste-o-som)).

**Fotos da Terra (Meteor-M N2-4):** este satélite russo fotografa o que está embaixo dele e transmite na hora, linha por linha. A imagem de uma passagem boa cobre alguns milhares de quilômetros.

1. No cartão **Satélites**, veja quando ele passa. Quanto mais alta a passagem, melhor.
2. Na hora, clique em **Acompanhar**, ou deixe marcada a sintonia automática.
3. Veja a imagem crescer no cartão **Meteor-M (fotos da Terra)**. Ao fim, ela fica guardada ali embaixo, neste navegador. Para baixar, clique nela.

O sinal soa como chiado, mesmo quando está bom: guie-se pelo cartão. **SINAL FRACO** quer dizer que o satélite foi ouvido, mas sem força para formar a imagem, e faixas pretas são trechos perdidos. Em **Imagem**, escolha as cores ou um canal; os canais mudam conforme a época e a hora, e à noite só os térmicos mostram alguma coisa. Se a foto sair de cabeça para baixo, marque **Girar 180°**. As bordas aparecem espremidas, porque o satélite as vê de lado. O decodificador já leu uma gravação real curta, mas ainda falta confirmar uma passagem ao vivo: conte se funcionou com o seu rádio.

O FT8 foi testado com gravações reais de outros receptores e já recebeu uma estação real com um HackRF, em 7,074 MHz. Os decodificadores de navios, de pagers e de radiossondas foram testados só com sinais simulados, e a recepção de satélites ainda não foi confirmada com um de verdade. Conte se funcionou com o seu rádio.

O SDR Web não abre a voz de rádios digitais, como DMR, P25 e NXDN, nem comunicações cifradas. Do DMR, do P25 e do NXDN, mostra só os dados técnicos: o tipo da rede, se há alguém falando, se a fala é cifrada e quantos pacotes de dados passaram.

## 8. Aviões no mapa (ADS-B)

1. Conecte o rádio, com a antena perto de uma janela ou ao ar livre. O sinal vem em linha reta do avião.
2. Clique em **✈ Radar ADS-B**. O aplicativo ajusta a frequência, a taxa e o ganho. No computador, a tela passa para **Dividido**, com o espectro em cima e o mapa embaixo, e o painel abre na aba **Decodif.** No celular, aparece só o mapa.
3. Na barra do mapa, clique em **Referência** e digite a sua posição, ou use **Usar minha localização**. As distâncias são contadas a partir dela. Sem isso, o centro é o aeroporto de Ribeirão Preto.
4. Espere alguns minutos. Um avião pode aparecer na tabela antes de aparecer no mapa, porque a posição vem em mensagens separadas.

### Até onde você recebe

O cartão **Alcance por direção**, na aba **Decodif.**, guarda o avião mais distante recebido em cada direção. O mesmo desenho aparece no mapa, em roxo: o botão **Alcance** mostra ou esconde.

- Defina antes a sua posição em **Referência**. Cada lugar tem o seu gráfico.
- Deixe recebendo por alguns dias. Uma direção vazia pode ser só falta de avião. Uma direção sempre mais curta que as outras costuma ser um prédio, um morro ou a parede do lado oposto da antena.
- Passe o mouse sobre uma direção, ou toque nela, para ver a distância e a altitude do avião. A curvatura da Terra limita o alcance a uns 400 km, mesmo com aviões altos.
- **Exportar…** baixa a imagem ou uma planilha. Leia o aviso antes de publicar: o arquivo não leva as suas coordenadas, mas ajuda a descobrir onde a antena está.

### Compare duas antenas

O cartão **Comparar antenas**, logo abaixo, mede qual delas recebe mais mensagens de aviões.

1. Clique em **✈ Radar ADS-B** com a primeira antena conectada. Dê um nome a cada antena.
2. Clique em **Medir** e espere 1 minuto, sem mexer em nada.
3. Troque a antena, no mesmo lugar, e clique em **Medir** na outra. Se você usa a alimentação de antena, desligue-a antes de soltar o cabo.
4. Volte à primeira antena e meça de novo.

A terceira medida existe porque os aviões mudam a cada minuto: sem ela, a segunda antena pode parecer melhor só porque chegaram mais voos. O aplicativo compara avião por avião e diz o quanto confiar:

| Resultado | O que significa |
| --- | --- |
| **Resultado confiável** | A diferença se manteve ao voltar à primeira antena e é maior do que os aviões explicariam. Ainda assim, cerca de 1 em cada 20 pode estar errado |
| **Indício** | Há diferença, mas faltam medidas ou aviões para confirmar |
| **Sem diferença prática** | As duas são equivalentes, com menos de 25% de diferença |
| **Inconclusivo** ou **Poucos aviões** | Não dá para saber ainda. Meça mais vezes ou em outro horário |

O resultado vale para 1090 MHz, naquele lugar. Uma antena melhor para aviões pode ser pior em FM ou VHF. Com três medidas ou mais, ele também vai para o **Registro**.

### O mapa de ruas e o fim da recepção

O botão **Mapa Dark** troca o radar simples, que funciona sem internet, por um mapa de ruas, que precisa dela.

**Ao terminar,** clique em **Espectro** para voltar à tela normal e **reduza o ganho** na aba **Rádio**. O radar usa ganho alto, que atrapalha as outras faixas. No HackRF, volte a LNA 24 dB e VGA 20 dB e desligue o pré-amplificador. No RTL-SDR, ligue o ganho automático.

## 9. Memórias e scanner

**Não sabe o que procurar?** Use o [Caçador](#deixar-o-rádio-procurar-sozinho-caçador), no fim desta seção.

**Salvar um canal:** sintonize, abra **Memórias** e clique em **+ Salvar atual**. Marque **Incluir no Scanner automático** se quiser que ele entre na varredura. Para levar os canais a outro computador, use **JSON ↓** ou **CSV ↓** e, no outro, **Importar ↑**.

O aplicativo já vem com alguns canais. Os de aviação são de Ribeirão Preto: troque pelos do seu aeroporto.

**Procurar sinais:** na aba **Scanner**, escolha:

- **Memórias**, para percorrer os canais salvos; ou
- **Faixa**, para varrer um trecho, como 118 a 137 MHz em AM com passo de 25 kHz.

Clique em **▶ Iniciar Scanner**. Ele para em cada sinal, espera e segue. Clique em **Pular** para ignorar um canal até o fim da sessão. Sinais encontrados ficam na lista: clique em um para voltar a ele.

- Para em ruído? Aumente o **Limiar SNR** para 18 a 20 dB.
- Passa direto por sinais? Diminua o limiar ou aumente o **Tempo por canal**.
- Para guardar o que ele achar, marque **Gravar os sinais encontrados**.

**Descobrir o que há no ar:** o modo **Varredura**, na mesma aba, percorre uma faixa grande em pouco tempo e lista os sinais, sem parar para ouvir.

1. Conecte o rádio, abra **Scanner** e clique em **Varredura**.
2. Escolha uma faixa pronta ou digite o início e o fim em MHz.
3. Clique em **▶ Iniciar varredura**. O tempo que falta aparece embaixo do botão. No HackRF, de 30 a 300 MHz leva cerca de 1 minuto. O RTL-SDR recebe um trecho menor de cada vez e demora umas três vezes mais.
4. Clique em um sinal da lista para ouvi-lo.

Como ler a lista:

- **+20 dB** é quanto o sinal está acima do ruído.
- **Contínuo** ficou no ar durante a escuta. **Passageiro** apareceu só por um instante.
- **Sinal largo** ocupa mais de 1 MHz, como o das torres de celular. **Sinais curtos** próximos uns dos outros viram uma linha só.
- **Faixa** diz para que aquela parte do espectro costuma ser usada no Brasil. Não identifica quem está transmitindo.
- **Provável interferência** são linhas com espaçamento regular ou em múltiplos de relógios comuns em eletrônicos, como as que caem em MHz inteiros, que costumam vir de fontes, do computador ou do próprio receptor. É um palpite: marque a opção para vê-las.

Se procura voz ou dados, marque **Só sinais com largura de canal**: some a maior parte das linhas estreitas. Na aviação, deixe desmarcado, porque um avião sem falar é só uma portadora estreita.

Uma varredura é uma amostra: quem não transmitiu naquele instante não aparece. Para sinais que vão e vêm, escolha a escuta **Demorada** ou repita em outro horário. Se aparecer o aviso de **sinal forte demais**, diminua o ganho na aba **Rádio** e repita.

Durante a varredura não há som nem decodificação, e quem ouve pelo acesso remoto também fica sem som. No fim, ou se você sintonizar outra coisa, o rádio volta ao normal.

### Deixar o rádio procurar sozinho: Caçador

1. Conecte o rádio e clique em **Caçar sinais**, acima do espectro. Sem rádio, a caça roda no Demo, com sinais simulados.
2. Deixe a página aberta. O rádio escuta os lugares mais prováveis, varre de 30 a 1000 MHz e para alguns segundos em cada sinal promissor. Depois recomeça.
3. Veja os cartões na aba **Caçador**. Cada um explica o que é aquele tipo de sinal e lista o que foi encontrado.
4. Clique em um item para parar a caça e sintonizá-lo. **Parar caça** devolve o rádio ao canal em que ele estava.

A cada volta, o Caçador dá preferência aos sinais que ainda não visitou. No HackRF, a primeira volta deve levar cerca de 6 minutos, e no RTL-SDR, mais de 10.

Como ler os cartões:

- **Confirmado:** um decodificador leu o sinal.
- **Provável:** é um palpite pela faixa e pelo formato do sinal, com base no uso das faixas no Brasil.
- **Ainda sem identificação:** apareceu, mas nenhum decodificador o reconheceu. Pode ser outro serviço ou interferência.
- **Vezes** é em quantas escutas ou varreduras o sinal apareceu.

Durante a caça não há som, gravação nem canais vigiados de forma contínua, e transmissões rápidas podem escapar. Não aparecem o texto dos pagers nem a voz dos rádios digitais. As descobertas somem ao fechar a página, mas o que for decodificado fica no **Registro**. Se os avisos de sinal forte aparecerem, diminua o ganho na aba **Rádio**. No HackRF, só para procurar aviões, o Caçador usa ganho alto e depois volta ao seu.

## 10. Vigiar vários canais

Dá para receber até 4 canais de voz, além do que você está ouvindo.

1. Sintonize um canal em NFM ou AM.
2. Na aba **Rádio**, clique em **＋ Vigiar a frequência atual**.
3. Repita com os outros e sintonize o que quer ouvir.

Todos precisam caber na faixa que o rádio recebe de uma vez: cerca de 1,7 MHz na taxa de 2 MSPS. A lista avisa quando um canal está *fora da faixa recebida*. No HackRF, uma **Taxa de amostragem** maior alarga a faixa, mas exige mais do computador.

Cada transmissão é gravada e vai para o Registro. As de rádio digital (DMR, P25 e NXDN) vão só para o Registro, porque a gravação seria apenas ruído. **OUVIR** soma aquele canal ao som.

## 11. Gravações

**Áudio:** clique em **● REC** ou tecle <kbd>R</kbd>, e de novo para parar. **Auto-gravar quando squelch abrir**, na aba REC, grava só quando há sinal. Os arquivos são WAV.

**Sinal bruto (I/Q):** guarda tudo o que o rádio recebe, para reproduzir depois como se fosse ao vivo. É a melhor forma de mostrar um problema a quem vai investigá-lo. Ocupa cerca de 4 MB por segundo a 2 MSPS, até 1 GB. Para abrir uma captura SigMF, sua ou de outro programa, use **Abrir captura…**.

As gravações ficam **dentro do navegador**, no seu computador. Limpar os dados do site apaga todas, então baixe as que quiser guardar. Acima de 1 GB, os áudios automáticos mais antigos são removidos. As gravações manuais só saem quando você exclui.

## 12. Registro

A aba **Registro** guarda aviões, mensagens, emissoras, sinais do scanner, gravações e quedas do rádio. Dá para buscar, filtrar por tipo e período e exportar em CSV, que abre em planilhas.

Com um rádio conectado, ele também anota, a cada hora e no fim da recepção, um resumo com o tempo, a taxa medida e as perdas.

Cabem até 50 mil eventos, e os mais antigos saem primeiro. O que vem do Demo ou de uma captura não é guardado.

## 13. Deixar recebendo por muito tempo

- Deixe a página **visível**. Com ela visível, o aplicativo pede ao computador para não dormir. Minimizada ou em outra aba, o navegador pode deixá-la mais lenta.
- Se o cabo soltar, não feche a página: a recepção volta sozinha quando o rádio reaparece. Alguns RTL-SDR perdem a permissão ao serem desconectados e precisam ser conectados de novo à mão.
- Olhe **PERDAS** de vez em quando. O detalhe está em **Rádio → Diagnóstico da recepção**.
- Ao recarregar a página, a recepção para, e é preciso conectar o rádio de novo.

O funcionamento por dias seguidos sem ninguém por perto ainda não foi comprovado. Não dependa do SDR Web para segurança ou emergências.

### Ouvir de outro aparelho (acesso remoto)

O computador com o rádio pode mandar o som e o espectro para outro navegador, como o do celular. O recurso vem desligado e atende uma pessoa por vez. Alguém precisa estar no computador do rádio para fazer a conexão.

1. No computador do rádio, abra **Rádio → Compartilhar este rádio…**, escolha se quem ouve também pode mudar os ajustes, marque **Os aparelhos estão em redes diferentes** se for ouvir de fora de casa, e clique em **Criar convite**.
2. Envie o link para o outro aparelho. Nele, abra o link e toque em **Aceitar convite**.
3. Envie a resposta que aparecer de volta ao computador do rádio, cole no campo 2 e clique em **Conectar**. Faça isso em um ou dois minutos.

- Algumas redes, principalmente de celular e de empresas, bloqueiam a conexão direta. Se não conectar, tente por outra rede.
- Cada convite serve para uma conexão. Se ela cair, crie outro.
- Enquanto alguém ouve, uma faixa amarela aparece no computador do rádio, com o botão **Encerrar acesso**. As entradas e saídas ficam no Registro.
- Quem ouve pode mudar a frequência, o modo, os filtros e o ganho, se você permitir. O pré-amplificador e a alimentação de antena só podem ser ligados no computador do rádio.
- Mudar a frequência à distância também para o scanner e a gravação de sinal bruto no computador do rádio.
- Mapa, decodificadores, scanner e gravações não aparecem para quem ouve de longe.

## 14. Problemas comuns

| O que acontece | O que fazer |
| --- | --- |
| "WebUSB indisponível neste navegador" | Use Chrome, Edge ou Brave, com o endereço começando em `https://`. No Brave, o WebUSB pode estar desligado: se for o caso, tente no Chrome |
| O rádio não aparece na lista | Troque o cabo (alguns só carregam), use uma porta USB direta no computador e refaça a [seção 3](#3-prepare-o-rádio) |
| "Access denied" ou "Não foi possível assumir a interface USB" | Feche outros programas e abas que usem o rádio, desconecte e conecte o cabo. Se continuar, refaça a [seção 3](#3-prepare-o-rádio) |
| Conecta, mas não há som | Confira o volume, o botão 🔊 e se aparece "Áudio pausado". Se **SQ** mostra FECHADO, não há sinal acima do squelch |
| Só chiado | Confira a frequência, o modo e a antena. Depois aumente o ganho aos poucos |
| Som distorcido ou sinais repetidos por todo lado | Ganho demais: diminua até **CLIP** ficar em 0% |
| Som cortando, **PERDAS** subindo | Diminua a **Taxa de amostragem**, tire canais vigiados e feche outras abas. Troque o cabo se o diagnóstico mostrar perdas no USB |
| O rádio desconecta sozinho | Troque o cabo e evite hubs sem alimentação |
| Nenhum avião | Antena perto de uma janela e alguns minutos de espera. Confira se está em 1090 MHz a 2 MSPS |
| Um RTL-SDR conecta, mas não recebe nada | Pode ser um V4 ou ter outro sintonizador, que ainda não funcionam |
| O aplicativo parece antigo ou estranho depois de uma atualização | Recarregue a página e confira a versão na aba Ajuda |

## 15. Instalar, atualizar e usar sem internet

**Instalar:** no Chrome ou no Edge, use o ícone de instalação na barra de endereços, ou a opção de instalar no menu. O SDR Web passa a abrir como um programa.

**Atualizar:** basta abrir ou recarregar a página com internet. Suas memórias, gravações e ajustes continuam.

**Sem internet:** depois da primeira visita, o aplicativo abre e recebe sem conexão. Só o mapa de ruas e a atualização das órbitas dos satélites precisam de internet.

**No seu próprio computador:** baixe o arquivo **Source code (zip)** de uma [versão publicada](https://github.com/marcelsavegnago/sdr-web/releases), extraia, abra um terminal na pasta e rode `python3 -m http.server 8000` (no Windows, `py -m http.server 8000`). Depois, abra `http://localhost:8000`. Abrir o `index.html` com dois cliques não funciona. Memórias e gravações não passam de um endereço para outro.

## 16. Privacidade e lei

O SDR Web não tem servidor nem conta. O sinal, as gravações, o registro, a sua posição e o gráfico de alcance ficam no seu navegador. A página é carregada do GitHub, e o mapa de ruas busca imagens em servidores externos, que assim ficam sabendo a região que você está vendo. Se você usar o cartão **Satélites**, as órbitas são buscadas no site [CelesTrak](https://celestrak.org), que fica sabendo quais satélites você escolheu, mas não a sua posição.

A exceção é o [acesso remoto](#ouvir-de-outro-aparelho-acesso-remoto), se você o usar: o som, o espectro, os ajustes do rádio e o nome da emissora vão, cifrados, direto para o navegador de quem você convidou. Isso pode revelar a sua região, e cada lado pode descobrir o endereço de internet (IP) do outro. Se você marcar que os aparelhos estão em redes diferentes, os dois navegadores também consultam um servidor público da Cloudflare, que vê o endereço IP de cada um, mas não o som nem os controles. A posição de referência e a lista de aviões não são enviadas.

Receber não é o mesmo que poder divulgar. No Brasil, a [Lei 4.117/1962](https://www.planalto.gov.br/ccivil_03/leis/L4117Compilada.htm), nos artigos 55 a 57, protege as comunicações dirigidas a terceiros. Conheça a regra do seu país antes de ouvir, gravar ou compartilhar. Este manual não é orientação jurídica.

Antes de publicar uma gravação ou uma captura de tela, lembre que emissoras locais, aviões com posição e o gráfico de alcance revelam a sua região.

## 17. Pedir ajuda

Abra um relato no [GitHub](https://github.com/marcelsavegnago/sdr-web/issues), com:

1. O que você fez, o que esperava e o que aconteceu.
2. A versão, que está na aba **Ajuda**, o rádio e o sistema (Windows, Linux, macOS ou Android).
3. Se você conectou um rádio, o texto de **Rádio → Diagnóstico da recepção → Copiar diagnóstico**.

O relato é público: não inclua a sua localização. Relatos de RTL-SDR são especialmente úteis, também quando tudo funciona.
