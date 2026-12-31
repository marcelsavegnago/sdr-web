# Notas de versão

O número da sua versão aparece na aba **Ajuda** do SDR Web. Para atualizar, recarregue a página com internet.

<!-- A mais nova fica em cima. O título precisa ser "## Versão N": a publicação automática usa esse texto. -->

## Versão 58

- **Caçador:** um modo para quem não sabe que frequência procurar. Clique em **Caçar sinais** e deixe o rádio trabalhando: ele escuta os lugares mais prováveis, varre de 30 a 1000 MHz, para nos sinais promissores e tenta identificá-los, em voltas seguidas.
- As descobertas aparecem em cartões com uma explicação curta: aviões, navios, rádios FM, radioamadores, sensores, rádio digital, celular, TV e outros. Cada cartão diz se a identificação é **confirmada**, porque um decodificador leu o sinal, ou só **provável**.
- Clique em uma descoberta para parar a caça e sintonizá-la. Ao parar, o rádio volta ao canal em que estava.
- Enquanto caça, o rádio fica sem som. De redes de terceiros aparecem só dados técnicos, sem voz nem mensagens. As descobertas somem ao fechar a página, mas o que for decodificado fica no Registro.
- A caça foi testada com sinais simulados, e a identificação de FM e DMR, com gravações reais. Falta usá-la ao vivo com um rádio.

## Versão 57

- **DMR:** com sinal fraco, um trecho de ruído podia aparecer como uma fala de 0,1 segundo e entrar no total. Agora a fala só conta quando há mais de um sinal dela.

## Versão 56

- **P25:** com sinal fraco, a rede e o local do canal de controle voltam a aparecer mais rápido. Na versão 55, podiam levar mais de 40 segundos.

## Versão 55

- **P25 confirmado:** o código de acesso, a rede, o local, o canal de controle e o aviso da Fase 2 funcionaram com redes reais, em um HackRF. Falta confirmar as falas, a cifra e os dados. O NXDN ainda não foi testado com um rádio ligado ao SDR Web.
- **P25:** o número da rede e o do local só aparecem depois de repetidos. Antes, uma leitura errada podia mostrar uma rede que não existe. Os avisos de cifra e de emergência também ficaram mais rigorosos com sinal ruim.
- Enquanto há um sinal P25, os cartões **NXDN** e **DMR** não tentam mais ler o mesmo canal: o do NXDN chegou a acender por engano.

## Versão 54

- **P25 e NXDN:** o SDR Web reconhece mais dois sistemas de rádio digital, além do DMR, com um cartão para cada um. Eles mostram o código de acesso (NAC no P25, RAN no NXDN), o número da rede e do local, se há alguém falando, por quanto tempo, se a fala é cifrada e quantos pacotes de dados passaram.
- Valem os mesmos limites do DMR: o SDR Web não abre a voz, as mensagens nem as posições, não decifra nada e não guarda os números de quem fala.
- No NXDN, são lidas as duas velocidades: a de canais de 6,25 kHz e a de 12,5 kHz. No P25, só a Fase 1; quando a rede também usa a Fase 2, o cartão avisa.
- **Canais vigiados:** transmissões P25 e NXDN aparecem com o nome do sistema e, como as de DMR, não são gravadas.
- No Demo, use 438,200 MHz (P25) e 438,300 MHz (NXDN).
- Os dois já leram gravações públicas de redes reais, feitas com outros receptores. Falta confirmar com um rádio ligado ao SDR Web.

## Versão 53

- **DMR, tipo de rede:** o cartão reconhece Capacity Plus, Linked Capacity Plus e Connect Plus (Motorola), XPT (Hytera) e Tier III, quando a rede se anuncia. No Capacity Plus, mostra o canal de repouso, onde os rádios esperam chamadas; no XPT, a repetidora livre.
- **DMR, cifra:** avisa quando a fala é cifrada e mostra o tipo (ARC4, DES, AES-128 ou AES-256) se a transmissão informar. O SDR Web não decifra nada.
- **DMR, dados:** conta os pacotes por tipo: mensagens de texto, localização (LRRP e GPS), registro de rádios, avisos curtos e outros. O texto e a posição não são abertos.
- Quem sintoniza no meio de uma fala também vê se ela é em grupo ou individual, e se é cifrada.
- Motorola e Hytera não publicam esses formatos. Eles foram conferidos com mensagens reais divulgadas por radioescutas, mas ainda falta confirmar com um rádio ligado ao SDR Web.

## Versão 52

- **Varredura:** com um filtro ligado, o título da lista mostra quantos sinais estão à vista e o total. Antes, mostrava só o total.
- Linhas em múltiplos do relógio do rádio (8 MHz no HackRF) vão para a provável interferência mesmo quando são um pouco mais largas.

## Versão 51

- **Lista da varredura mais curta:** linhas fixas em MHz inteiros e em múltiplos de 6,144 MHz, comuns perto de computadores e aparelhos digitais, vão para a provável interferência. A faixa da aviação fica de fora dessa regra.
- Nova opção **Só sinais com largura de canal (5 kHz ou mais)**, útil para quem procura voz ou dados.
- Sinais passageiros muito estreitos precisam ser fortes ou aparecer duas vezes.
- As correções da versão 50 foram conferidas em um HackRF: sumiram os falsos sinais largos e os grupos de milhares de sinais.

## Versão 50

- **Varredura mais limpa:** o primeiro uso com um HackRF, de 30 a 1000 MHz, funcionou, mas a lista trazia sinais falsos. Agora ela exige mais força dos sinais passageiros, ou que apareçam duas vezes, e ignora estalos que enchem o espectro inteiro.
- Ruído que sobe aos poucos deixa de aparecer como sinal largo, e mais linhas com espaçamento regular vão para a provável interferência.
- Se o computador não acompanhar, a varredura analisa menos espectros em vez de perder trechos do sinal.
- Falta conferir essas correções no rádio.

## Versão 49

- **O identificador de DMR foi confirmado com um HackRF e fala real**, em duas redes. O número da rede ainda só foi testado com sinal simulado: [conte como foi](https://github.com/marcelsavegnago/sdr-web/issues).
- O cartão **DMR** mostra quantas falas houve em cada canal e quanto duraram ao todo, porque a lista guarda só as mais recentes.
- As falas do Demo ou de uma captura não se misturam mais às do rádio.
- Os canais vigiados não gravam mais as transmissões em DMR, que só soam como ruído. Elas continuam no **Registro**, marcadas como DMR.

## Versão 48

- **Varredura de faixa:** na aba **Scanner**, o novo modo **Varredura** percorre uma faixa depressa e lista os sinais que encontra, com frequência, largura e força. No HackRF, de 30 a 300 MHz leva cerca de 1 minuto, e de 25 a 1800 MHz, cerca de 5 minutos.
- A lista separa sinais contínuos, passageiros e largos, junta grupos de sinais curtos e deixa à parte o que parece interferência. Clique em um sinal para sintonizar, ou exporte tudo em .csv.
- Um gráfico mostra a faixa inteira. Se o ganho estiver alto demais, o aplicativo avisa, porque isso cria sinais falsos.
- Durante a varredura não há som nem decodificação. No fim, o rádio volta à frequência e à taxa de antes.
- Conferido com sinais simulados e com gravações reais de um HackRF. Falta usar ao vivo: [conte como foi](https://github.com/marcelsavegnago/sdr-web/issues).

## Versão 47

- **Identificador de rádio digital (DMR):** sintonize em NFM um canal de DMR, comum em empresas e serviços, e o novo cartão **DMR**, na aba **Decodif.**, mostra o código de cor, a rede (quando ela se anuncia), se quem transmite é uma repetidora ou um rádio, e se há alguém falando em cada um dos dois canais.
- Lista quando e por quanto tempo houve fala, e anota no **Registro** cada DMR encontrado.
- De propósito, não abre a voz nem guarda os números de quem fala: são comunicações de terceiros.
- Conferido com uma repetidora real, captada por um HackRF enquanto ninguém falava. A detecção de fala e o número da rede só foram testados com sinal simulado: [conte como foi](https://github.com/marcelsavegnago/sdr-web/issues).
- No Demo, sintonize 438,500 MHz em NFM.

## Versão 46

- **VDL2:** o cartão agora avisa enquanto nada foi percebido e conta, em cada canal, as transmissões que o rádio percebeu mas não conseguiu ler. Assim dá para saber se não há sinal ou se ele chega fraco demais.

## Versão 45

- **Fotos da Terra pelo Meteor-M N2-4:** decodifica as imagens que esse satélite russo envia em 137,900 MHz enquanto passa sobre você, em cores ou um canal de cada vez, com opção de realçar o contraste, girar e baixar em PNG.
- O cartão **Satélites** mostra as passagens dele, e a sintonia automática também o acompanha. A imagem fica guardada no navegador ao fim de cada passagem. Para não acompanhar, desmarque em **Satélites e canais**.
- Canal pronto "Meteor-M N2-4 137.900 MHz", que também funciona no Demo.
- Conferido com uma gravação real de 2,4 segundos do N2-4, feita com outro receptor: todos os quadros foram lidos sem erro. Falta uma passagem inteira, ao vivo. Se funcionar com o seu rádio, [conte como foi](https://github.com/marcelsavegnago/sdr-web/issues).

## Versão 44

- **O FT8 já recebeu uma estação real com um HackRF**, em 7,074 MHz, à noite. Falta confirmar outras faixas e distâncias maiores: [conte como foi](https://github.com/marcelsavegnago/sdr-web/issues).
- O seletor de frequência do cartão FT8 acompanha o rádio. Antes, ele mostrava 14,074 MHz mesmo com o rádio em outra frequência, e **Sintonizar** podia tirar você da faixa certa.

## Versão 43

- **Mensagens digitais de aviões (VDL2):** decodifica a rede que vem substituindo o ACARS, perto de 136 MHz. Mostra matrícula, voo e texto das mensagens, o endereço de quem fala com quem e os aeroportos que cada estação de solo atende.
- Procura sozinho nos 16 canais de 136,600 a 136,975 MHz que couberem na faixa recebida, e mostra em quais chegou alguma coisa.
- Canal pronto "VDL2 (aviação)", em 136,975 MHz, que também funciona no Demo.
- Conferido com uma gravação pública de tráfego real, mas ainda não ao vivo. Se funcionar com o seu rádio, [conte como foi](https://github.com/marcelsavegnago/sdr-web/issues).

## Versão 42

- **Acesso remoto de fora de casa:** ao criar o convite, marque **Os aparelhos estão em redes diferentes**. O convite e a resposta continuam sendo trocados à mão, então alguém precisa estar no computador do rádio a cada acesso.
- Com a opção marcada, os dois navegadores consultam um servidor público da Cloudflare só para descobrir o próprio endereço de internet. O som e os controles seguem direto entre eles, cifrados. Desmarcada, como vem, nenhum serviço externo é usado.
- Algumas redes, principalmente de celular, bloqueiam a conexão direta. Nelas, o acesso não funciona. Falta testar entre duas redes de verdade.
- O acesso remoto na mesma rede foi testado com um HackRF, entre duas abas do mesmo computador: som, sintonia e ganho funcionaram, sem perdas na recepção.
- O aviso "O dono do rádio só permitiu ouvir" some quando o dono libera o controle.

## Versão 41

- **Alcance por direção:** um gráfico na aba **Decodif.**, também desenhado no mapa, mostra o avião mais distante recebido em cada direção. Ele se acumula com o tempo, e cada posição de referência tem o seu.
- O alcance fica só no seu navegador. Dá para exportar como imagem ou planilha, com um aviso: o formato pode ajudar a descobrir onde a antena está.
- **Comparar antenas:** mede duas antenas alternadamente pelas mensagens de aviões e diz se o resultado é confiável, só um indício ou inconclusivo, porque os aviões mudam entre uma medida e outra.
- As duas novidades foram testadas só com aviões simulados.

## Versão 40

- **Satélites:** o novo cartão, na aba Decodif., mostra quando a Estação Espacial e outros satélites passam sobre você nas próximas 24 horas, em que direção e a que altura. A sua posição não sai do navegador.
- **Sintonia automática:** se você marcar a opção, o aplicativo sintoniza cada passagem, corrige a frequência enquanto o satélite se move (efeito Doppler) e depois volta ao canal ou ao scanner de antes.
- **Imagens da Estação Espacial:** o botão e o canal pronto passam para 437,550 MHz, a frequência das séries de 2026. Antes era 145,800 MHz.
- As imagens SSTV recebidas ficam guardadas no navegador, com data e frequência. Antes, cada imagem apagava a anterior.
- As passagens foram conferidas com outro programa de órbitas. A recepção de um satélite de verdade ainda não foi testada: [conte como foi](https://github.com/marcelsavegnago/sdr-web/issues).

## Versão 39

- **FT8, para ouvir radioamadores do mundo todo.** O SDR Web lê ao mesmo tempo as dezenas de estações que dividem um canal e mostra indicativo, força do sinal, mensagem e distância, com as estações no mapa. Só recepção.
- Na aba **Decodif.**, escolha a frequência no cartão **FT8 (radioamadores)** e clique em **Sintonizar**. No Demo, use 14,074 MHz. É preciso uma antena para ondas curtas.
- O relógio do computador não precisa estar certo: se estiver errado, o aplicativo ainda lê as mensagens e avisa.
- O radar agora se afasta até o outro lado do mundo, com a direção de cada estação FT8 na tabela.
- Medido com 60 gravações reais de outros receptores: leu 90% das mensagens que o programa WSJT-X leu nelas. Ainda falta confirmar com um HackRF: [conte como foi](https://github.com/marcelsavegnago/sdr-web/issues).

## Versão 38

- **Acesso remoto:** ouça e controle o rádio de outro navegador, como o do celular, por um convite criado em **Rádio → Compartilhar este rádio…**. A conexão é direta e cifrada, sem servidor. Nesta versão, os dois aparelhos precisam estar na mesma rede.
- Vem desligado. Quem é convidado só ouve, até você permitir mudar os ajustes, e uma faixa no alto da tela mostra que há alguém conectado, com o botão para encerrar.
- O pré-amplificador e a alimentação de antena não podem ser ligados à distância, e a posição do receptor não é enviada.
- Testado entre dois navegadores com o Demo. Falta testar com um rádio de verdade.

## Versão 37

- O Mapa Dark volta a mostrar as ruas. O serviço que fornecia as imagens (CARTO) passou a exigir uma chave, e o mapa mostrava só o aviso "API KEY REQUIRED". Agora elas vêm do OpenStreetMap, escurecidas pelo aplicativo.

## Versão 36

- **Radiossondas no mapa (RS41):** recebe os balões meteorológicos que transmitem entre 400 e 406 MHz e mostra posição, altitude, velocidade de subida ou descida, trajeto e bateria, com correção de erros.
- Canal pronto "Radiossondas (RS41)", em 403 MHz, que também funciona no Demo. Cada balão real usa a sua frequência: procure o sinal nessa faixa.
- Testado só com sinais simulados. Se você receber um balão real, [conte como foi](https://github.com/marcelsavegnago/sdr-web/issues).

## Versão 35

- O componente do mapa de ruas (Leaflet) agora vem junto com o aplicativo, e não mais de um site externo. Só as imagens do mapa continuam vindo de fora.

## Versão 34

- **Interface em português, inglês e espanhol.** O SDR Web abre no idioma do navegador, e em inglês quando esse idioma não está disponível. Para trocar, use **Idioma**, na aba Visual: a mudança vale na hora, sem parar a recepção, e fica guardada.
- Datas e números seguem o idioma escolhido.
- Os canais que vêm prontos também são traduzidos. Os nomes que você digitou ficam como estão, e os eventos já registrados continuam no idioma em que foram gravados.
- As mensagens curtas que o próprio navegador ou o sistema mostram, como o pedido de acesso ao USB, seguem o idioma deles.

## Versão 33

- O Registro não perde mais os últimos eventos quando a página fecha com o computador ocupado. Antes, o resumo "Página fechada durante a recepção" podia sumir.

## Versão 32

- **Navios no mapa (AIS):** nome, velocidade, rumo, tipo e destino, com os dois canais (161,975 e 162,025 MHz) recebidos ao mesmo tempo. A exportação em .txt e .json inclui as mensagens em NMEA, que programas de navegação leem.
- **Pagers (POCSAG):** mensagens de texto e de números a 512, 1200 e 2400 baud. O Registro guarda só o endereço, sem o texto, porque as mensagens podem ser particulares.
- Canais prontos "AIS (navios)" e "POCSAG DAPNET", que também funcionam no Demo.
- Em janelas baixas, os níveis em dB do espectro não ficam mais um sobre o outro.
- Os dois decodificadores foram testados só com sinais simulados. Se você receber um sinal real, [conte como foi](https://github.com/marcelsavegnago/sdr-web/issues).

## Versão 31

- Em janelas baixas, o waterfall não cobre mais os botões do mapa no modo Dividido, como Referência e Mapa Dark.
- Digitar uma frequência não quebra mais o cabeçalho em duas linhas.

## Versão 30

- **Manual em português**, da instalação aos aviões no mapa: [MANUAL.md](https://github.com/marcelsavegnago/sdr-web/blob/main/MANUAL.md).
- **Versão visível** na aba Ajuda, com links para o manual, estas notas e o relato de problemas.
- **APRS no Brasil:** o canal pronto usava 144,390 MHz, que é da América do Norte. Agora usa 145,570 MHz. Quem já tinha o canal salvo sem alterações recebe a correção. O sinal simulado continua em 144,390 MHz, no canal "APRS Demo".
- O texto de "Copiar diagnóstico" informa a versão.

## Versão 29

- O Registro guarda um resumo da recepção (tempo, taxa medida e perdas) ao encerrar, quando o rádio cai e a cada hora.
- Ao reconectar, o Registro diz quanto tempo ficou sem sinal e se o rádio saiu do USB ou se só a transferência falhou.

## Versão 28

- O computador não dorme enquanto o rádio recebe e a página está visível. Dá para desligar na aba Rádio.

## Versão 27

- Menos falhas em taxas altas: as filas de recepção suportam pausas maiores do navegador.

## Versão 26

- Melhorias de uso por teclado, leitor de tela e toque. A ajuda ganhou uma aba própria.

## Versão 25

- Menos perdas a 8 MSPS com o squelch automático ligado.
- O RDS lê mais dados e não identifica mais emissoras erradas a partir de ruído.

## Versão 24

- **Canais vigiados:** até 4 canais de voz recebidos junto com o sintonizado.

## Versão 23

- Processamento cerca de duas vezes mais rápido.

## Versão 22

- **Registro:** histórico pesquisável do que foi recebido, com exportação em CSV.

## Versão 21

- **Reconexão automática** quando o cabo USB solta.

## Versão 20

- Gravações e capturas ficam guardadas no navegador depois de fechar a página.
- As opções do scanner são lembradas, e as emissoras de FM não geram mais subtons falsos.

## Versão 19

- O squelch automático não abre mais com ruído em pulsos.

## Versão 18

- **Squelch automático**, ligado por padrão.
- No HackRF, a sintonia manual evita a interferência do centro da faixa.

## Versão 17

- Alimentação de antena de 3,3 V no HackRF, sempre com confirmação.

## Versão 16

- **FM estéreo**, também nas gravações.

## Versão 15

- Redução de ruído, filtro de apitos e filtro de estalos.

## Versão 14

- O ADS-B lê mais mensagens fracas, medido com sinais reais.

## Versão 13

- Primeira melhoria de sensibilidade do ADS-B e aviso de ganho baixo nas capturas.

## Versão 12

- Gravação e reprodução do sinal bruto (I/Q), contagem de perdas e correção de frequência.

## Versão 11

- Correção de 12 problemas de uso, principalmente no celular. Os ajustes e o último canal passam a ser lembrados.

## Versão 10

- Recepção USB contínua, melhor rejeição de estações vizinhas e novo decodificador ACARS.
- Posição do receptor configurável no radar.

## Versões 1 a 9

- Primeiras versões: HackRF One, RTL-SDR e Demo, espectro e waterfall, seis modos, memórias, scanner, ADS-B, ACARS, APRS, RDS, Morse, sensores de 433 MHz, subtons, SSTV e NOAA APT.
