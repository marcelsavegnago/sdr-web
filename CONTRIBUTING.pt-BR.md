[English](CONTRIBUTING.md) · **Português (BR)**

# Como contribuir com o SDR Web

Dá para ajudar sem programar: o relato de quem tem outro rádio costuma ser o que mais falta ao projeto. Escreva em português, inglês ou espanhol.

## Teste com o seu rádio

Estas partes nunca foram confirmadas com um aparelho ou sinal real:

| O quê | O que é preciso |
| --- | --- |
| **RTL-SDR** com sintonizador R820T ou R820T2 | O receptor. Sintonizar uma emissora FM já é um teste útil. O RTL-SDR Blog V4 e o V4L ainda não funcionam |
| **Navios (AIS)** | Um HackRF ou RTL-SDR perto do mar ou de um rio com navegação comercial |
| **Pagers (POCSAG)** | Uma rede de pagers ao alcance, como a DAPNET, de radioamadores, em 439,9875 MHz |
| **Rádio digital (DMR)** | Uma rede DMR ao alcance que se anuncie: Tier III, Capacity Plus, Connect Plus ou XPT. O código de cor e a detecção de fala já foram confirmados: faltam a rede, a cifra e os pacotes de dados. Não anexe a captura, que é comunicação de terceiros |
| **Rádio digital (P25 e NXDN)** | Uma rede P25 Fase 1 ou NXDN ao alcance. O código, a rede e o canal de controle do P25 estão confirmados: faltam as falas, a cifra e os pacotes de dados dele, e todo o NXDN, que só leu gravações de outros receptores. Conte o que apareceu, sem dizer de quem é a rede nem anexar a captura, que é comunicação de terceiros |
| **Mensagens de aviões (VDL2)** | Um HackRF ou RTL-SDR com antena para a faixa aérea, perto de um aeroporto ou de uma rota movimentada, em 136,975 MHz |
| **Balões meteorológicos (RS41)** | Um HackRF ou RTL-SDR com antena para 400 MHz, ao alcance de uma estação que lance radiossondas Vaisala RS41 |
| **Satélites** | Um HackRF ou RTL-SDR com antena para 137 MHz (fotos do Meteor-M) ou 437 MHz e vista do céu, durante uma passagem mostrada no cartão Satélites |
| **Radioamadores (FT8)** | Um HackRF com antena para ondas curtas, como 10 metros de fio. Até agora, uma estação real foi recebida, em 7,074 MHz: faltam outras faixas e distâncias maiores |

Conte como foi no [formulário de teste com rádio](https://github.com/marcelsavegnago/sdr-web/issues/new?template=2-radio-test.yml), mesmo que tudo tenha funcionado ou que nada tenha aparecido.

## Relate um defeito

Use o [formulário de defeito](https://github.com/marcelsavegnago/sdr-web/issues/new?template=1-bug.yml). Ele pede a versão, que está na aba **Ajuda**, e o texto de **Rádio → Diagnóstico da recepção → Copiar diagnóstico**, que não contém a sua localização.

Para ideias e perguntas, [abra um relato em branco](https://github.com/marcelsavegnago/sdr-web/issues/new).

## Antes de compartilhar uma captura

Tudo no GitHub é público, e um anexo fica público assim que é enviado.

- **Uma captura pode revelar a sua região.** Ela guarda tudo o que o rádio recebeu, com data e frequência. Emissoras locais, e navios ou aviões com posição, mostram onde você está. Imagens do mapa também.
- **Mensagens de pager podem ser particulares.** Não publique o texto, os endereços nem capturas que as contenham. Diga apenas quantas apareceram e se estavam legíveis.
- **Não compartilhe conversas de terceiros.** Conheça a lei do seu país antes de gravar ou publicar.

Para gravar, use **Sinal bruto (I/Q)** na aba **REC** e baixe o arquivo `.sigmf`. Poucos segundos bastam: a 2 MSPS, são cerca de 4 MB por segundo. O GitHub não aceita anexos `.sigmf`, então compacte em um `.zip` de até 25 MB.

Capturas também podem virar testes automáticos: veja [`tests/captures/`](tests/captures/README.md).

## Mude o código

Para uma mudança grande, abra antes um relato para combinarmos o caminho.

O projeto tem três regras fixas:

1. **Só recepção.** Nada de código de transmissão nos drivers dos rádios.
2. **Sem dependências.** As únicas exceções são o Leaflet, usado no mapa online, e o satellite.js, usado nas órbitas. Os dois ficam em `vendor/`.
3. **Sem etapa de build.** Os arquivos do repositório são os que o navegador executa.

O [README](README.pt-BR.md#arquitetura-do-projeto) descreve os módulos e [como rodar o aplicativo e os testes](README.pt-BR.md#rodando-localmente-e-testes). Antes de abrir um pull request:

- Rode `node --test tests/*.test.mjs`. Se mudou a interface, rode também os testes de navegador.
- Inclua um teste para o que corrigiu ou criou. Um decodificador novo também precisa de um sinal simulado no modo Demo, para que qualquer pessoa o experimente sem rádio.
- Diga o que você testou com um rádio de verdade e o que testou só com sinais simulados.
- Se mudou arquivos do aplicativo, aumente a versão e descreva a mudança em português no `CHANGELOG.md`, [como explica o README](README.pt-BR.md#rodando-localmente-e-testes). Mudanças só na documentação ou nos testes mantêm a versão.
- Se a interface ou um decodificador mudou, atualize o [`MANUAL.md`](MANUAL.md).
- Escreva os commits e o título do pull request em inglês, no formato `tipo(escopo): resumo`. Por exemplo: `fix(scanner): ignore stale hits after retuning`.

As contribuições são publicadas sob a [licença MIT](LICENSE) do projeto.
