[English](README.md) · [Português (BR)](README.pt-BR.md) · **Español**

<div align="center">

<img src="icons/icon.svg" alt="Icono de SDR Web" width="80" height="80" />

# SDR Web

**Una consola de radio definida por software, solo de recepción, que funciona íntegramente en tu navegador.**<br />
Conecta un HackRF One o un RTL-SDR mediante WebUSB, explora el espectro y decodifica señales de aeronaves, sensores meteorológicos e imágenes de satélites, sin compilación y sin backend.

[![Demo en vivo en GitHub Pages](https://img.shields.io/badge/GitHub%20Pages-Demo%20en%20vivo-2ea44f?style=for-the-badge&logo=githubpages&logoColor=white)](https://marcelsavegnago.github.io/sdr-web/)
[![Solo recepción](https://img.shields.io/badge/Radio-RX--ONLY-blue?style=for-the-badge)](#estrictamente-rx-only-seguridad-y-uso-legal)
[![Sin compilación](https://img.shields.io/badge/Zero%20Build-Pure%20ES%20Modules-f7df1e?style=for-the-badge&logo=javascript&logoColor=black)](#arquitectura-del-proyecto)
[![WebUSB](https://img.shields.io/badge/WebUSB-HackRF%20%26%20RTL--SDR-orange?style=for-the-badge)](#primeros-pasos)
[![Licencia MIT](https://img.shields.io/badge/Licencia-MIT-green?style=for-the-badge)](LICENSE)

### [▶ Abrir SDR Web en vivo en GitHub Pages](https://marcelsavegnago.github.io/sdr-web/)

**[Manual (en portugués)](MANUAL.md)** · **[Notas de versión (en portugués)](CHANGELOG.md)**

¿Aún no tienes un SDR? Haz clic en **Demo** para explorar la consola con señales simuladas.

</div>

---

- [Vista previa](#vista-previa)
- [Características](#características)
- [Estrictamente RX-only: seguridad y uso legal](#estrictamente-rx-only-seguridad-y-uso-legal)
- [Primeros pasos](#primeros-pasos)
- [Atajos de teclado](#atajos-de-teclado)
- [Arquitectura del proyecto](#arquitectura-del-proyecto)
- [Ejecución local y pruebas](#ejecución-local-y-pruebas)
- [Contribuir](#contribuir)
- [Licencia](#licencia)

## Vista previa

Todas las capturas siguientes se tomaron con la aplicación en ejecución en **Modo Demo**, con señales simuladas. Muestran la interfaz en portugués de Brasil; la aplicación también está disponible en español e inglés.

### Consola principal — espectro, cascada y RDS

![Consola principal de SDR Web sintonizada en 99,500 MHz WFM, con espectro, cascada, medidor S y RDS decodificado](docs/screenshots/console-spectrum.png)

### Radar ADS-B — seguimiento de aeronaves

![SDR Web en vista dividida a 1090 MHz, con marcadores de aeronaves ADS-B, trayectorias de vuelo y tabla de aeronaves](docs/screenshots/radar-adsb.png)

### Decodificadores de imágenes — SSTV

![Pestaña de decodificadores de SDR Web mostrando una imagen SSTV decodificada línea a línea en 145,800 MHz](docs/screenshots/decoders-images.png)

## Características

### Hardware y conectividad

- **HackRF One mediante WebUSB:** acceso directo desde el navegador, con controles de LNA, VGA y preamplificador de RF (1 MHz–6 GHz).
- **RTL-SDR mediante WebUSB:** compatible con dispositivos RTL2832U y sintonizadores R820T/R820T2 (24 MHz–1,766 GHz), con ganancia automática y manual.
- **Modo Demo:** genera señales I/Q sintéticas para todos los modos de demodulación y decodificadores, de modo que puedes probar toda la aplicación sin conectar ningún hardware.
- **PWA instalable:** un manifiesto y un service worker guardan la aplicación en caché para usarla sin conexión después de la primera visita.
- **Diseño adaptable:** funciona en ordenadores de escritorio, tabletas y teléfonos. En Android, usa Chrome y un adaptador USB-OTG para conectar tu SDR.
- **Tres idiomas:** español, inglés y portugués (Brasil). La aplicación sigue el idioma del navegador y se puede cambiar en la pestaña Visual, sin detener la recepción.

### DSP en Web Worker y visualización

- **DSP fuera del hilo principal:** el procesamiento de señales y la decodificación se ejecutan en un Web Worker de módulos, manteniendo la interfaz fluida.
- **Espectro y cascada:** renderizado HiDPI, FFT seleccionable de **1024 / 2048 / 4096** puntos, retención de picos (Peak Hold), suavizado, zoom de **1×–16×** con desplazamiento y cuatro paletas (Classic, Viridis, Turbo, Magma).
- **Seis demoduladores:** `WFM`, `NFM`, `AM`, `USB`, `LSB` y `CW`, con ancho de banda ajustable, filtro de canal **Butterworth de 4.º orden** en los modos estrechos y un filtro FIR que rechaza las emisoras vecinas.
- **Acondicionamiento de señal:** eliminación de la componente DC en I/Q y remuestreo continuo a exactamente **48.000 Hz**, además de AGC rápido, medio, lento o desactivado y silenciador (squelch) automático (se abre 6 dB por encima del ruido medido; siempre abierto en SSB y CW) o manual. El squelch automático no silencia los decodificadores.
- **Alimentación de antena (HackRF):** activa 3,3 V (hasta 50 mA) para antenas activas. Pide confirmación, nunca se activa sola y se apaga al desconectar.
- **FM estéreo:** separa los canales izquierdo y derecho de las emisoras y pasa gradualmente a mono cuando la señal se debilita. Las grabaciones se guardan en estéreo.
- **Tratamiento del ruido:** reducción de ruido en tres niveles, filtro de silbidos (automático o manual) y filtro de chasquidos. Solo afectan al audio que se oye y se graba, salvo el filtro de chasquidos, que actúa antes de la demodulación. ADS-B y 433 MHz reciben siempre la señal original.
- **Indicadores y sintonía:** medidor S (S1–S9+40 dB), indicadores de SNR y de saturación, VFO digital con dígitos que se ajustan con clic o con la rueda del ratón, y entrada directa de frecuencia. Arrastra los bordes del filtro o la línea del silenciador directamente sobre el espectro.
- **Grabación de audio:** grabación WAV PCM de 16 bits, manual o activada por el silenciador. Las grabaciones de audio y las capturas I/Q quedan guardadas en el navegador, en tu disco, hasta que las borres; al superar 1 GB, se eliminan los audios automáticos más antiguos.
- **Grabación y reproducción de I/Q:** guarda todo lo que recibe la radio en una captura [SigMF](https://sigmf.org) (hasta 1 GB) y reprodúcela después como si fuera una radio. También se abren capturas de otros programas (`ci8`, `cu8`, `ci16_le` y `cf32_le`).
- **Canales vigilados:** hasta 4 canales de voz (NFM o AM) de la misma banda se reciben junto con el sintonizado. Cada transmisión se graba y se registra, y se pueden oír a la vez.
- **Registro de eventos:** aviones, barcos, mensajes ACARS y APRS, avisos de buscapersonas (sin el texto), sensores, emisoras, subtonos, aciertos del escáner, grabaciones, caídas de la radio y un resumen por hora de la recepción quedan guardados en el navegador (hasta 50 000), con búsqueda, filtros y exportación en CSV.
- **Reconexión automática:** si el cable USB se suelta, la recepción vuelve sola cuando la radio reaparece, con la misma sintonía, tasa y escáner. La alimentación de antena vuelve apagada.
- **Equipo despierto:** mientras la radio recibe y la página está visible, el equipo no se suspende. Se puede desactivar en la pestaña Radio.
- **Acceso remoto (desactivado por defecto):** otro navegador puede escuchar la radio y, si el dueño lo permite, sintonizarla. La conexión es directa y cifrada (WebRTC), se abre con una invitación y admite un visitante a la vez, con códigos intercambiados a mano. Entre redes diferentes, una opción hace que los dos navegadores consulten un servidor STUN público de Cloudflare para descubrir su propia dirección; las redes que bloquean conexiones directas no funcionan. El preamplificador de RF y la alimentación de antena no se pueden encender a distancia, y la posición del receptor no se envía. Probado con un HackRF entre dos pestañas del mismo equipo; falta probarlo entre dos redes reales.
- **Diagnóstico de la recepción:** el indicador **PÉRDIDAS** cuenta los fallos con pérdida de muestras: bloques descartados por el ordenador, huecos en la entrega USB y desbordamientos informados por el firmware del HackRF (API USB 1.06 o posterior).
- **Corrección de frecuencia:** ajusta el error del cristal en ppm o mídelo con una emisora FM fuerte. Cada tipo de radio guarda su propio valor.

### Memorias y escáner inteligente

- **Banco de memorias:** incluye frecuencias predefinidas de aviación, FM comercial, APRS, radioaficionados y satélites. Guarda, edita, busca y filtra canales por grupo; sobre el espectro aparecen marcadores en los que puedes hacer clic. Las memorias se guardan en `localStorage` y las nuevas frecuencias predefinidas se añaden automáticamente. El volumen, el silenciador, los ajustes visuales y el último canal también se recuerdan entre visitas.
- **Importación y exportación:** intercambia memorias en JSON o CSV (RFC 4180), con detección de duplicados.
- **Escaneo de memorias y de rangos:** recorre los canales guardados (opcionalmente solo los de un grupo) o barre un rango de frecuencias en pasos de 12,5, 25, 50 o 100 kHz, con tiempos de comprobación y de espera configurables.
- **Barrido de rango amplio:** recorre un rango grande (de 25 a 1800 MHz en unos 5 minutos con el HackRF) y muestra las señales encontradas, con frecuencia, ancho e intensidad. Distingue señales continuas, pasajeras y anchas, separa la probable interferencia y exporta en CSV. Usado en vivo con un HackRF de 30 a 1000 MHz; todavía no con un RTL-SDR.
- **Eliminación del efecto del pico DC:** el escáner, y la sintonía manual en el HackRF, ajustan el hardware **+200 kHz** por encima del canal objetivo y desplazan la señal digitalmente de vuelta, dejando el pico DC central del HackRF fuera del canal.
- **Detección por SNR normalizada:** utiliza un umbral de SNR normalizado según el ancho de banda del canal (12 dB por defecto), independiente del silenciador de escucha. Al cambiar de frecuencia, el detector se reinicia y se descartan los datos antiguos del Worker.
- **Límites y control de ruido:** tiempo máximo por canal (15 segundos por defecto, ajustable hasta 60 segundos o sin límite), **pausa temporal de 60 segundos** para los canales que alcanzan ese límite y botón **Pular (Saltar)** para ignorar canales ruidosos durante la sesión.
- **Historial interactivo:** haz clic en cualquier registro para detener el escaneo y sintonizar su frecuencia y modo. La sintonía manual también detiene el escáner.
- **Grabación automática con metadatos:** inicia un WAV solo después de que la señal se mantenga durante **150 ms**, sin interrumpir una grabación manual en curso. Los archivos WAV incluyen frecuencia, modo, ancho de banda, fuente y SNR máxima como metadatos estándar `LIST/INFO`.

### Decodificadores en vivo y mapa radar

| Decodificador | Qué hace | Frecuencia en Demo / sugerida |
| --- | --- | --- |
| **ADS-B** | Detecta preámbulos Mode-S y tramas PPM, verifica el CRC-24 y decodifica mensajes **DF17** con indicativo, altitud, posición CPR, velocidad, rumbo y velocidad vertical. Las aeronaves desaparecen tras 90 segundos de inactividad. | 1090 MHz, 2 MSPS |
| **ACARS** | Demodula MSK de 2400 baudios, comprueba la paridad y el CRC-16, y extrae la matrícula de la aeronave, el vuelo, la etiqueta y el texto del mensaje. | 131,550 MHz AM |
| **VDL2** | Recibe VDL Modo 2, la red digital más nueva entre aviones y tierra (D8PSK de 31,5 kbit/s). Decodifica a la vez los 16 canales de 136,600 a 136,975 MHz que quepan en la banda recibida, corrige errores con Reed-Solomon, comprueba el CRC-16 y muestra direcciones, mensajes ACARS y los aeropuertos que atienden las estaciones de tierra. Comprobado con una grabación pública de tráfico real; aún sin confirmar en vivo. | 136,975 MHz |
| **APRS** | Demodula AFSK de 1200 baudios (Bell 202), valida HDLC y CRC-16, interpreta paquetes AX.25 y muestra las estaciones en el mapa (posiciones sin comprimir, comprimidas y Mic-E). | 144,390 MHz NFM (Demo), 145,570 MHz en Brasil |
| **AIS** | Recibe los dos canales a la vez (GMSK de 9600 baudios), comprueba el CRC-16 y muestra barcos en el mapa con nombre, velocidad, rumbo, tipo y destino, además de estaciones costeras y boyas. Exporta en NMEA 0183. Probado solo con señal simulada. | 161,975 y 162,025 MHz NFM |
| **POCSAG** | Lee buscapersonas a 512, 1200 y 2400 baudios, con corrección BCH de hasta dos bits por palabra: dirección, función y mensaje de texto o numérico. Probado solo con señal simulada. | 439,9875 MHz NFM (Demo y red de radioaficionados DAPNET) |
| **DMR** | Identifica radio digital DMR (4FSK de 9600 bit/s) sin abrir la voz: código de color, repetidor o radio, número y tipo de la red (Tier III, Capacity Plus, Connect Plus, XPT) con el canal de reposo, si hay alguien hablando en cada canal, por cuánto tiempo y con qué cifrado, y cuántos paquetes de datos de cada tipo pasaron. No muestra los números de quien habla, ni texto o posición, y no descifra nada. Código de color y detección de voz confirmados con un HackRF en redes reales; red, cifrado y datos, solo con señal simulada y mensajes publicados. | 438,500 MHz NFM (Demo) |
| **P25 / NXDN** | Identifica radio digital P25 Fase 1 y NXDN (4800 y 9600 bit/s) sin abrir la voz: código de acceso (NAC o RAN), número de la red y del sitio, si hay alguien hablando, por cuánto tiempo y con qué cifrado, y cuántos paquetes de datos pasaron. No muestra los números de quien habla, ni mensajes o posición, y no descifra nada. Código, red, sitio y canal de control de P25 confirmados con un HackRF en redes reales; voz, cifrado y datos de P25, y todo NXDN, solo con grabaciones públicas o señal simulada. | 438,200 MHz (P25) y 438,300 MHz (NXDN) NFM (Demo) |
| **RS41** | Recibe radiosondas Vaisala RS41, de globos meteorológicos (GFSK de 4800 baudios), corrige errores con Reed-Solomon, comprueba el CRC-16 de cada bloque y muestra número de serie, posición, altitud, velocidad de ascenso y trayecto en el mapa. Probado solo con señal simulada. | 400 a 406 MHz NFM (403,000 MHz en el Demo) |
| **FT8** | Lee decenas de radioaficionados de todo el mundo en un solo canal de voz, hasta cerca de -20 dB, sin necesitar un reloj exacto: indicativo, señal, mensaje y distancia, con las estaciones en el mapa. En 60 grabaciones reales, leyó el 90 % de los mensajes que leyó WSJT-X. Hasta ahora, recibió una estación real con un HackRF. | 14,074 MHz USB (Demo), 7,074 MHz de noche y otras bandas |
| **RDS** | Extrae la subportadora de 57 kHz de WFM y decodifica los datos de la emisora FM: PI, nombre de la estación (PS) y RadioText (RT). | 99,500 MHz WFM |
| **CW Morse** | Usa un filtro Goertzel de 700 Hz y un umbral adaptativo, estimando automáticamente la velocidad entre 8 y 35 PPM. | 144,100 MHz CW |
| **ISM 433,92 MHz** | Decodifica telemetría meteorológica OOK/PPM de sensores **Nexus/Rubicson** y **Prologue**: ID, canal, temperatura, humedad y estado de la batería. Exporta en JSON o CSV. | 433,920 MHz AM |
| **CTCSS / DCS** | Detecta **50 tonos CTCSS** (67,0–254,1 Hz) y **104 códigos DCS** (normales e invertidos) en FM de banda estrecha, antes del filtrado de voz. | 146,520 MHz (88,5 Hz), 438,950 MHz (123,0 Hz) |
| **SSTV** | Detecta automáticamente los códigos VIS y dibuja línea a línea imágenes **Martin M1/M2**, **Scottie S1/S2**, **Robot 36** y **PD120**. Incluye selección manual de modo, corrección de inclinación y descarga en PNG. Las imágenes recibidas se guardan en el navegador. | 437,550 MHz NFM (ISS) |
| **Meteor-M LRPT** | Recibe las fotos de la Tierra que envía el Meteor-M N2-4 (QPSK desplazado, 72 mil símbolos/s), con corrección de errores Viterbi y Reed-Solomon. Las muestra en color o un canal a la vez, con realce de contraste, giro y descarga en PNG, y guarda una imagen por paso en el navegador. Comprobado con una grabación corta del satélite real; aún sin confirmar en vivo. | 137,900 MHz NFM |
| **NOAA APT** | Demodula la subportadora AM de 2400 Hz y se sincroniza con Sync A/B. Alterna entre las paletas de blanco y negro, falso color MSA e infrarrojo térmico, y descarga la imagen en PNG. La NOAA apagó sus satélites APT (15, 18 y 19) en 2025, por lo que funciona con la señal simulada del modo Demo. | 137,100 MHz NFM ancho (Demo) |

- **Mapa radar interactivo:** alterna entre las vistas **Espectro**, **Mapa Radar** y **Dividido**. Los marcadores de aeronaves giran según su rumbo y dejan trayectorias de vuelo; la tabla adjunta muestra altitud, velocidad, rumbo y distancia, y las estaciones APRS aparecen en el mismo mapa.
- **Dos motores de mapa:** un mapa oscuro en línea con **Leaflet** y OpenStreetMap, o un **radar vectorial sin conexión** integrado que no necesita internet. Usa el botón **Referencia** para definir la posición de tu receptor, que se guarda solo en tu navegador; la predeterminada es la ubicación pública del aeropuerto de Ribeirão Preto (SBRP).
- **Alcance por dirección:** un gráfico polar, también dibujado en el mapa, guarda el avión más lejano recibido en cada dirección. Se guarda solo en tu navegador, y la exportación avisa de que la forma puede ayudar a localizar la antena.
- **Comparación de antenas:** mide dos antenas alternándolas según los mensajes ADS-B recibidos y dice si el resultado es fiable o si puede deberse solo a los aviones que pasaron.
- **Satélites:** próximos pasos de la Estación Espacial y de otros satélites sobre tu posición, con horario, dirección y altura. Durante el paso, la aplicación sintoniza, corrige el efecto Doppler y vuelve al canal o al escáner anterior, sola si lo permites. La recepción de un satélite real aún no se ha confirmado.
- **ADS-B con un clic:** el botón **✈ Radar ADS-B** sintoniza 1090 MHz, configura 2 MSPS, aplica una ganancia de recepción alta, activa el decodificador y abre el radar (vista dividida en pantallas grandes).
- **Exportación de decodificadores:** exporta los mensajes decodificados en TXT o JSON.

## Estrictamente RX-only: seguridad y uso legal

SDR Web es un receptor **100 % pasivo**.

- Los controladores WebUSB de [HackRF One](js/hackrf.js) y [RTL-SDR](js/rtlsdr.js) **no contienen comandos de transmisión**. El controlador de HackRF implementa únicamente los modos **OFF (0)** y **RECEIVE (1)** y rechaza cualquier otro modo; las pruebas automatizadas verifican esta restricción.
- El decodificador **ISM 433,92 MHz** se limita a **telemetría meteorológica** (temperatura, humedad, batería y canal). Las ráfagas OOK no reconocidas se muestran solo como estadísticas agregadas de RF, como el ancho de pulso y la SNR.
- El procesamiento de señales se realiza localmente en tu navegador. El proyecto no tiene backend, y solo el acceso remoto, opcional, envía la recepción a otro navegador, el de quien invites; el mapa en línea solicita las teselas del mapa a proveedores externos, mientras que el radar vectorial funciona sin conexión. La tarjeta Satélites obtiene las órbitas de CelesTrak, que recibe el número del satélite, pero no tu posición.
- Los codificadores de señal existen únicamente para generar las señales simuladas del Modo Demo y para las pruebas. No transmiten nada.

Usa SDR Web de acuerdo con las leyes de radiocomunicaciones y privacidad de tu país. Algunas frecuencias y comunicaciones están restringidas o protegidas; tú eres responsable de asegurarte de que la recepción, la grabación y la difusión de las señales sean legales.

## Primeros pasos

1. Abre **[SDR Web en GitHub Pages](https://marcelsavegnago.github.io/sdr-web/)**.
2. Conecta tu SDR y haz clic en **HackRF** o **RTL-SDR**; después, selecciona el dispositivo en la ventana USB del navegador. Para probar la aplicación sin dispositivo, haz clic en **Demo**.
3. Elige un canal en **Memorias**, haz clic en el espectro o usa el botón **MHz** para introducir una frecuencia. Para aeronaves, haz clic en **✈ Radar ADS-B**.
4. Ajusta la ganancia en la pestaña **Radio** y consulta los datos decodificados en **Decodif.** (Decodificadores).
5. Haz clic en **Detener** para detener la recepción o salir del Modo Demo. Conectar un dispositivo físico también finaliza automáticamente el Modo Demo. En móviles y tabletas, los botones de conexión se ocultan durante la recepción: toca **Detener** antes de cambiar de radio.

Puedes instalar SDR Web como aplicación desde la barra de direcciones o el menú del navegador.

### Requisitos del navegador y del sistema

- **Recepción con hardware:** usa **Google Chrome, Microsoft Edge o Brave** mediante HTTPS (o `localhost`), ya que WebUSB requiere un contexto seguro y un navegador compatible. En Brave, puede ser necesario permitir WebUSB en la configuración del sitio.
- **Modo Demo:** funciona en cualquier navegador moderno, incluso sin WebUSB.
- **Android:** usa Chrome con un adaptador USB-OTG. Un adaptador con alimentación externa puede ayudar si el teléfono no suministra suficiente energía al SDR.
- **Windows:** instala un controlador **WinUSB** para tu dispositivo con [Zadig](https://zadig.akeo.ie/).

### Permisos USB en Linux

Cierra cualquier otro programa que esté usando la radio (por ejemplo, GQRX, SDR++, dump1090, `rtl_433`, `hackrf_transfer` o un servicio de monitorización en segundo plano) antes de conectarla desde el navegador. Solo una aplicación puede usar el dispositivo a la vez.

Si el dispositivo no aparece o el navegador indica un error de permisos, añade reglas udev:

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

Después, desconecta y vuelve a conectar el dispositivo. La mayoría de las distribuciones de Linux también instalan estas reglas con los paquetes `hackrf` y `rtl-sdr`. Si un RTL-SDR sigue ocupado, es posible que el controlador DVB-T del núcleo (`dvb_usb_rtl28xxu`) lo esté utilizando; descargar ese módulo permite que el navegador acceda al receptor.

### Ganancias recomendadas para HackRF

| Uso | Amplificador de RF | LNA | VGA |
| --- | --- | --- | --- |
| **VHF/UHF, FM comercial, escáner** | OFF | 24 dB | 20–30 dB |
| **ADS-B 1090 MHz** | ON | 40 dB | 36–42 dB (el botón Radar ADS-B usa 40 dB) |

- Empieza con ganancias bajas y auméntalas gradualmente. Si el indicador **CLIP** supera el 0 %, reduce la ganancia.
- Al activar ADS-B, la ganancia de recepción aumenta y no se restablece después. **Vuelve a reducir la ganancia** cuando regreses a VHF/UHF.
- Para ADS-B, usa una antena de 1090 MHz o de banda ancha con buena visibilidad del cielo, preferiblemente cerca de una ventana.
- En entornos con mucho ruido, sube el umbral **Limiar SNR** del escáner a 18–20 dB.

## Atajos de teclado

| Tecla | Acción |
| --- | --- |
| <kbd>1</kbd> – <kbd>6</kbd> | Seleccionar WFM, NFM, AM, USB, LSB o CW |
| <kbd>←</kbd> / <kbd>→</kbd> | Sintonía fina hacia abajo / arriba, según el paso del modo actual |
| <kbd>+</kbd> / <kbd>-</kbd> | Aumentar / reducir el zoom del espectro |
| <kbd>M</kbd> | Silenciar / activar el audio |
| <kbd>R</kbd> | Iniciar / detener la grabación WAV |
| <kbd>Espacio</kbd> | Pausar / reanudar el audio |

Con el foco en un dígito de la frecuencia (llegue con <kbd>Tab</kbd>), <kbd>↑</kbd> / <kbd>↓</kbd> cambian el dígito y <kbd>←</kbd> / <kbd>→</kbd> pasan al vecino.

Los atajos se ignoran mientras escribes en un campo o usas una lista desplegable, y los atajos del navegador (con <kbd>Ctrl</kbd>, <kbd>Alt</kbd> o <kbd>Cmd</kbd>) siguen funcionando.

| Ratón o pantalla táctil | Acción |
| --- | --- |
| Hacer clic o arrastrar en el espectro o en la cascada | Sintonizar esa frecuencia |
| Arrastrar los bordes del filtro | Cambiar el ancho de banda del canal |
| Arrastrar verticalmente la línea amarilla | Ajustar el silenciador (en modo manual) |
| Rueda del ratón o pellizco con dos dedos | Zoom entre 1× y 16× |
| <kbd>Shift</kbd> + arrastrar, o arrastrar la regla de frecuencia | Desplazar el espectro |
| Hacer clic en la mitad superior o inferior de un dígito del VFO, o girar la rueda sobre él | Aumentar o reducir ese dígito |

## Arquitectura del proyecto

SDR Web es un sitio estático creado con **ES Modules puros**. No hay dependencias de npm, empaquetadores ni pasos de compilación; Leaflet, que usa el mapa en línea opcional, y los cálculos de órbita de satellite.js están incluidos en [`vendor/`](vendor/).

```text
HackRF One / RTL-SDR (WebUSB) ─┐
                               ├─► Muestras I/Q ─► Web Worker DSP ─► Espectro y cascada
Generador de señales Demo ─────┘                   • Eliminación DC  Audio y WAV
                                                   • FFT             Decodificadores ─► Mapa radar
                                                   • Demodulación    Imágenes
```

```text
sdr-web/
├── index.html            # Interfaz de la aplicación
├── styles.css            # Estilos adaptables
├── manifest.webmanifest  # Manifiesto de la PWA
├── sw.js                 # Service worker (red primero, caché como respaldo)
├── icons/                # Icono de la aplicación
├── js/                   # Controladores, DSP, decodificadores y módulos de la interfaz
├── tests/                # Pruebas automatizadas (ejecutor de pruebas de Node.js)
└── docs/screenshots/     # Capturas de pantalla del README
```

| Módulo | Responsabilidad |
| --- | --- |
| [`js/app.js`](js/app.js) | Controlador principal: conexiones, sintonía e integración entre módulos |
| `js/ui-*.js` | Paneles de la interfaz: memorias, escáner, radar, decodificadores, sensores, imágenes y grabaciones |
| [`js/state.js`](js/state.js), [`js/dom.js`](js/dom.js) | Estado compartido de la interfaz y utilidades del DOM |
| [`js/i18n.js`](js/i18n.js), [`js/i18n-dom.js`](js/i18n-dom.js), [`js/lang/`](js/lang) | Idiomas de la interfaz: detección, selector y diccionarios |
| [`js/tuning.js`](js/tuning.js) | Decide la frecuencia central del hardware y el desplazamiento digital |
| [`js/usb-stream.js`](js/usb-stream.js) | Lectura USB continua con varias transferencias en cola |
| [`js/hackrf.js`](js/hackrf.js) | Controlador WebUSB de solo recepción para HackRF One |
| [`js/rtlsdr.js`](js/rtlsdr.js) | Controlador WebUSB de solo recepción para RTL-SDR (RTL2832U + R820T/R820T2) |
| [`js/demo.js`](js/demo.js) | Generador de señales I/Q sintéticas para el Modo Demo |
| [`js/dsp-worker.js`](js/dsp-worker.js) | Punto de entrada del Web Worker e intercambio de mensajes |
| [`js/dsp.js`](js/dsp.js) | FFT, filtrado, eliminación de DC, demodulación, remuestreo y envío a los decodificadores |
| [`js/spectrum.js`](js/spectrum.js) | Renderizador HiDPI del espectro y la cascada, zoom, desplazamiento y paletas |
| [`js/audio.js`](js/audio.js) | Reproducción mediante Web Audio con búfer circular (AudioWorklet, con ScriptProcessor como alternativa) |
| [`js/noise.js`](js/noise.js) | Filtros de ruido para la escucha: reducción, silbidos y chasquidos |
| [`js/stereo.js`](js/stereo.js) | Decodificación de FM estéreo |
| [`js/wav.js`](js/wav.js) | Codificación y grabación WAV PCM de 16 bits con metadatos `LIST/INFO` |
| [`js/memories.js`](js/memories.js) | Banco de memorias persistente, frecuencias predefinidas e importación y exportación JSON/CSV |
| [`js/scanner.js`](js/scanner.js) | Escáner de memorias y de rangos, confirmación por SNR, pausas temporales e historial de señales |
| [`js/hunter.js`](js/hunter.js) | Cazador: lugares que visitar, elección de señales y hallazgos |
| [`js/sweep.js`](js/sweep.js) | Barrido de rango: análisis del espectro de cada tramo, lista de señales y probable interferencia |
| [`js/decoders.js`](js/decoders.js) | Decodificadores de CW Morse, APRS/AX.25 y RDS de FM |
| [`js/aprs-position.js`](js/aprs-position.js) | Formatos de posición APRS |
| [`js/adsb.js`](js/adsb.js) | Decodificador ADS-B Mode-S, decodificación de posiciones y seguimiento de aeronaves |
| [`js/acars.js`](js/acars.js) | Demodulador ACARS MSK e intérprete de mensajes |
| [`js/vdl2.js`](js/vdl2.js) | Decodificador de VDL Modo 2 (aviación) |
| [`js/ais.js`](js/ais.js) | Receptor AIS, intérprete de mensajes y seguimiento de barcos |
| [`js/pocsag.js`](js/pocsag.js) | Decodificador de buscapersonas POCSAG |
| [`js/dmr.js`](js/dmr.js) | Identificador de DMR, sin voz |
| [`js/dmr-names.js`](js/dmr-names.js) | Nombres de las redes DMR |
| [`js/p25.js`](js/p25.js) | Identificador de P25 Fase 1, sin voz |
| [`js/nxdn.js`](js/nxdn.js) | Identificador de NXDN, sin voz |
| [`js/four-level.js`](js/four-level.js) | Lo que comparten DMR, P25 y NXDN: filtros, conteo de voz y señales de prueba |
| [`js/digital-names.js`](js/digital-names.js) | Nombres de lo que encuentran los identificadores de radio digital |
| [`js/ui-digital.js`](js/ui-digital.js) | Tarjetas de P25 y NXDN |
| [`js/rs41.js`](js/rs41.js) | Decodificador y seguimiento de radiosondas RS41 |
| [`js/reed-solomon.js`](js/reed-solomon.js) | Corrección de errores Reed-Solomon, usada por RS41, VDL2, Meteor-M, DMR y P25 |
| [`js/ft8.js`](js/ft8.js) | Receptor FT8 y seguimiento de las estaciones |
| [`js/ft8-message.js`](js/ft8-message.js) | Mensajes, CRC y código corrector de errores de FT8 |
| [`js/fsk.js`](js/fsk.js) | Búsqueda del inicio de las transmisiones, usada por AIS, POCSAG, DMR, P25 y NXDN |
| [`js/map.js`](js/map.js) | Radar vectorial sin conexión y mapa oscuro con Leaflet |
| [`vendor/leaflet/`](vendor/leaflet/) | Leaflet 1.9.4 sin modificaciones, con su propia [licencia BSD de 2 cláusulas](vendor/leaflet/LICENSE) |
| [`js/radar-ref.js`](js/radar-ref.js) | Posición de referencia del radar |
| [`js/coverage.js`](js/coverage.js) | Alcance por dirección, en cada lugar |
| [`js/antenna-compare.js`](js/antenna-compare.js) | Estadística de la comparación de antenas |
| [`js/settings.js`](js/settings.js) | Ajustes y último canal, guardados en el navegador |
| [`js/version.js`](js/version.js) | Número de versión de la aplicación |
| [`js/recordings.js`](js/recordings.js) | Lista de grabaciones y límite de espacio |
| [`js/event-log.js`](js/event-log.js) | Registro consultable de eventos y exportación en CSV |
| [`js/channels.js`](js/channels.js) | Recepción de varios canales a la vez |
| [`js/wake-lock.js`](js/wake-lock.js) | Mantiene el equipo despierto durante la recepción |
| [`js/remote-protocol.js`](js/remote-protocol.js) | Acceso remoto: códigos de invitación, mensajes y validación |
| [`js/remote-link.js`](js/remote-link.js) | Acceso remoto: conexión WebRTC |
| [`js/ui-remote.js`](js/ui-remote.js) | Acceso remoto: pantallas de quien comparte y de quien escucha |
| [`js/reconnect.js`](js/reconnect.js) | Reconexión automática de la radio |
| [`js/recording-store.js`](js/recording-store.js) | Grabaciones guardadas en disco por el navegador (IndexedDB) |
| [`js/sigmf.js`](js/sigmf.js), [`js/iq-recorder.js`](js/iq-recorder.js), [`js/replay.js`](js/replay.js) | Capturas I/Q: formato del archivo, grabación y reproducción |
| [`js/diagnostics.js`](js/diagnostics.js) | Recuento de muestras perdidas |
| [`js/ppm.js`](js/ppm.js) | Corrección de frecuencia y su medición |
| [`js/ism433.js`](js/ism433.js) | Decodificador de sensores meteorológicos Nexus/Rubicson y Prologue |
| [`js/ctcss.js`](js/ctcss.js) | Detector de señalización subaudible CTCSS y DCS |
| [`js/sstv.js`](js/sstv.js) | Decodificador SSTV y generador de imágenes simuladas |
| [`js/lrpt.js`](js/lrpt.js) | Decodificador LRPT del Meteor-M y señal de satélite simulada |
| [`js/noaa.js`](js/noaa.js) | Decodificador NOAA APT, paletas de colores y señal de satélite simulada |
| [`js/satellites.js`](js/satellites.js) | Lista de satélites, órbitas, pasos, efecto Doppler y sintonía automática |
| [`vendor/satellite.js/`](vendor/satellite.js/) | Las partes usadas de satellite.js 7.2.0, con su propia [licencia MIT](vendor/satellite.js/LICENSE.md) |

## Ejecución local y pruebas

Sirve el repositorio con cualquier servidor HTTP estático. Abrir `index.html` directamente como archivo no funciona, porque los navegadores restringen los ES Modules y los Web Workers en URL `file://`.

```bash
git clone https://github.com/marcelsavegnago/sdr-web.git
cd sdr-web
python3 -m http.server 8000
```

Después, abre `http://localhost:8000`. Puedes publicar los mismos archivos en cualquier alojamiento estático con HTTPS.

Ejecuta las pruebas automatizadas con Node.js (sin instalar dependencias):

```bash
node --test tests/*.test.mjs
```

Para probar los decodificadores con señales reales, añade capturas a [`tests/captures/`](tests/captures/README.md).

Estas pruebas cubren DSP y demodulación, los controladores de solo recepción, las memorias, el escáner, la grabación WAV y todos los decodificadores. Las pruebas de navegador ejecutan la interfaz en modo Demo y necesitan Playwright:

```bash
npm install --no-save playwright
npx playwright install chromium
node --test tests/e2e/app.e2e.mjs
```

GitHub Actions ejecuta ambas en cada pull request y en cada push a `main`.

Si modificas archivos de la aplicación para publicarla, aumenta en 1 la versión en [`js/version.js`](js/version.js) y en `CACHE_NAME`, en [`sw.js`](sw.js), para que las PWA instaladas sustituyan sus cachés antiguas. Describe el cambio al principio de [`CHANGELOG.md`](CHANGELOG.md): al llegar a `main`, se convierte en una versión publicada en GitHub.

## Contribuir

Los informes de errores, las pruebas con radio y las pull requests son bienvenidos: consulta la [guía para contribuir](CONTRIBUTING.md) (en inglés) o [abre un informe](https://github.com/marcelsavegnago/sdr-web/issues/new/choose). RTL-SDR, AIS y POCSAG aún necesitan pruebas con dispositivos y señales reales. Mantén el proyecto como solo recepción, sin dependencias y sin compilación, y ejecuta las pruebas antes de enviar cambios. Elimina cualquier dato de ubicación personal de grabaciones, exportaciones o capturas de pantalla antes de adjuntarlos a una incidencia pública.

Para añadir un idioma, copia [`js/lang/en.js`](js/lang/en.js), traduce los valores (las claves son los textos en portugués del código) y registra el archivo en `LANGUAGES`, en [`js/i18n.js`](js/i18n.js), y en [`sw.js`](sw.js). El comando `node --test tests/i18n.test.mjs` muestra lo que falte.

## Licencia

Publicado bajo la [Licencia MIT](LICENSE). Copyright (c) 2026 Marcel Savegnago.

El mapa en línea opcional utiliza [Leaflet](https://leafletjs.com/) y datos de mapa de los colaboradores de [OpenStreetMap](https://www.openstreetmap.org/copyright), con teselas del [servidor estándar de OpenStreetMap](https://operations.osmfoundation.org/policies/tiles/).

Los pasos de satélites usan [satellite.js](https://github.com/shashwatak/satellite-js) y las órbitas de [CelesTrak](https://celestrak.org/).
