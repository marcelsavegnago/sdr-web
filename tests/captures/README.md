# Capturas reais

Coloque aqui capturas `.sigmf` feitas com um rádio de verdade. `node --test tests/captures.test.mjs`
decodifica cada uma e compara com um arquivo `.json` de mesmo nome:

```json
{
  "config": { "mode": "AM", "bandwidthHz": 10000, "offsetHz": 0 },
  "expect": { "adsbFrames": 20 }
}
```

- `config` (opcional) vai direto para o `DspEngine`. Sem ele, valem o modo e a largura gravados na captura.
- `expect` traz o mínimo de cada item: `adsbFrames`, `acarsMessages`, `aprsPackets`, `ismPackets`,
  `aisMessages`, `pocsagMessages`, `vdl2Frames`, `sstvRows` e `noaaLines`. Para textos, use `rdsPs` ou `cwText`, que precisam aparecer no resultado.

Prefira capturas curtas (até 20 MB) e só de sinais que você pode compartilhar: este repositório é público.
Não inclua conversas de terceiros nem mensagens de pager, exceto as que você mesmo enviou.
Aviões e navios com posição e emissoras locais revelam a região do receptor; `adsb-weak.sigmf` só tem trechos sem
posição, sem data, de um avião de linha aérea.
