# Fluent Copilot

**Rompe las barreras del idioma. Abre nuevas oportunidades.**

[English](README.md) · [Hoja de ruta](docs/ROADMAP.md) · [Cómo contribuir](CONTRIBUTING.md)

Fluent Copilot es un proyecto de escritorio de código abierto para profesionales que quieren comunicarse con más confianza en inglés. Nació de una dificultad común entre desarrolladores de Latinoamérica: explicar una decisión técnica en otro idioma mientras la conversación avanza.

Queremos ayudar a las personas a expresar sus propias ideas en el momento y a practicar después, para que cada vez necesiten menos asistencia.

> **Desarrollo inicial:** El mantenedor [validó la captura experimental de audio](docs/STATUS.md#fc-poc-001) en un Mac Intel. El prototipo requiere macOS 14.6 o posterior. La transcripción de inglés en vivo con Deepgram, la traducción en vivo al español con OpenAI y el almacenamiento de credenciales en el Llavero de macOS están implementados detrás de activaciones explícitas; esperan validación manual pendiente. Las sugerencias manuales de respuesta con OpenAI y la conversión de una idea en español a inglés (primer MVP de FC-040) están implementadas detrás de clics explícitos en botones y esperan revisión del mantenedor y validación manual. Todavía no hay sugerencias automáticas ni instalador.

## Qué funciona hoy

Elige un micrófono en **Input device** y pulsa **Start microphone** para solicitar acceso y medir tu voz. Detén la captura antes de cambiar de dispositivo. Usa **Refresh inputs** tras reconectar un micrófono o cambiar los permisos. Se [verificaron la captura de micrófono y la recuperación en un Mac Intel](docs/STATUS.md#fc-010--microphone-capture).

En **Output device**, elige el dispositivo que reproduce tu audio autorizado y pulsa **Start system audio**. Usa audífonos. Se capturan todas las aplicaciones que reproducen audio en esa salida. Los dispositivos dúplex no son compatibles. Para cambiar de salida, detén la captura, pulsa **Refresh outputs**, selecciona otra salida y vuelve a iniciar. [Se verificaron la selección de salida y la recuperación en un Mac Intel](docs/STATUS.md#fc-011--system-audio-capture). El audio sin procesar nunca pasa por IPC.

La transcripción de inglés en vivo es opcional por fuente. Marca **Transcribe microphone/system audio with Deepgram (English)** antes de pulsar Start. La interfaz avisa que el audio de esa fuente se envía fuera del equipo a `wss://api.deepgram.com/v1/listen` bajo los términos de tu cuenta de Deepgram (con exclusión de mejora del modelo solicitada mediante `mip_opt_out=true`). Deja la casilla desmarcada para captura local solo de medidor; el audio nunca se envía si no activas la transcripción para esa fuente. El consentimiento es una intención de un solo uso por fuente: se consume en el intento de inicio de esa fuente (se limpia de inmediato incluso si falla al instante), premarcar ambas fuentes conserva la intención de la otra y, mientras está activa, la casilla refleja el estado remoto nativo; refrescar o cambiar de dispositivo limpia solo esa fuente. Mientras la transcripción remota está conectando, escuchando o reconectando, el estado de la fuente lo indica explícitamente. Para cambiar la opción debes detener la fuente. Sin la casilla marcada no se crea sesión con el proveedor, no se convierte PCM para envío ni se abre conexión de red.

Aparecen segmentos parciales y finales por fuente con la métrica **Transcript lag (interim)**, mientras Stop y el medidor permanecen encima de la transcripción acotada y desplazable; no se graba ni guarda audio ni transcripción. Stop cancela la transcripción directamente y con prontitud, sin enviar audio nuevo después de detenerse. El audio capturado antes de abrir la primera conexión (DNS/TLS/handshake) o durante una reconexión se descarta y cuenta como frames descartados en vez de reproducirse; los reintentos son acotados y pueden dejar un vacío en la transcripción. [Estado de FC-021](docs/STATUS.md#fc-021--live-stt).

La traducción en vivo al español es una activación explícita por fuente separada que requiere la transcripción de inglés y se consume en cada inicio. Marca **Translate finalized microphone/system transcript to Spanish with OpenAI** antes de pulsar Start. La interfaz avisa que solo el texto final en inglés de esa fuente —nunca audio ni texto parcial— se envía fuera del equipo a `https://api.openai.com/v1/responses` con `gpt-5.4-mini`, `store: false`, sin herramientas ni historial, salida limitada e instrucciones fijas para producir español neutro de Latinoamérica fiel preservando términos técnicos e identificadores; aplican los términos de procesamiento/retención y los cargos de tu cuenta de OpenAI. Las traducciones completadas aparecen emparejadas con su segmento final en inglés mediante un id estable, con fase/estado de traducción, errores estáticos, cuenta de segmentos descartados y **Translation latency (last completed)** medida desde que se acepta y encola el final hasta que se acepta el resultado (última muestra, no un percentil). La cola acotada y no bloqueante entrega cada final único una sola vez; si la cola está llena, descarta trabajos de traducción sin afectar la transcripción en inglés ni los medidores, y un fallo o tiempo agotado de traducción detiene solo la traducción de esa sesión. Stop y el cierre cancelan con prontitud la traducción pendiente o en curso y se ignoran resultados obsoletos. No se registra ni guarda transcripción ni traducción. [Estado de FC-030](docs/STATUS.md#fc-030--live-english-spanish-translation).

**Asistencia manual (primer MVP de FC-040):** En **Manual assistance**, dos acciones explícitas envían solo lo que tú envías —nunca de forma automática— al endpoint fijo de OpenAI Responses (`gpt-5.4-mini`, `store: false`, sin herramientas ni historial de conversación) usando tu clave de OpenAI (guardada en la entrada separada de esta app en el Llavero o como sobrescritura `OPENAI_API_KEY`). Antes de los botones, la interfaz avisa qué texto se envía, que no se envían audio, transcripción parcial ni historial, y que aplican los términos y cargos de tu cuenta de OpenAI. **Response suggestion** convierte tu **Context or question** editable (el texto escrito por ti funciona solo, sin captura) en una respuesta breve, natural y pronunciable en inglés más su significado en español, basada solo en tu contexto; debe pedir aclaración cuando falta información y no debe inventar credenciales, hechos, acuerdos ni capacidades. **Spanish idea to English** convierte tu idea escrita en español en inglés natural de estilo hablado preservando la intención. Cada segmento final en inglés de cualquiera de las dos fuentes tiene un botón explícito **Use as context** que copia solo ese segmento seleccionado al contexto editable sin enviar nada y enfoca/desplaza ese campo a la vista; nunca se copian automáticamente parciales ni historial. **Clear inputs and results** vacía ambos campos, resultados y errores y cancela el trabajo activo. Solo hay una solicitud activa a la vez con id de cancelación por solicitud: editar o copiar en el campo propio de la acción activa (solo si su valor cambió), pulsar **Cancel request**, que una nueva solicitud la reemplace, Clear o cerrar/salir la cancela (incluida una lectura del Llavero pendiente) y los resultados/cancelaciones tardíos se ignoran; editar el campo no relacionado mantiene pendiente la otra acción. El texto pegado que excede el límite (longitud bruta incluyendo espacios) se informa sin enviarse en vez de truncarse en silencio. La captura, transcripción, traducción y medidores siguen funcionando de forma independiente. No se agrega texto a voz, envío/habla en tu nombre, persistencia ni registros. [Estado de la asistencia manual](docs/STATUS.md#fc-040--manual-response-suggestions-and-spanish-idea-to-english).

**Credenciales de Deepgram y OpenAI:** En la sección **Deepgram credential** puedes guardar o reemplazar explícitamente una clave en la entrada propia de esta app en el Llavero de macOS (`local.fluentcopilot.desktop` / `deepgram-api-key`) o eliminar solo esa entrada. La sección **OpenAI credential** funciona igual con su propia cuenta fija separada (`local.fluentcopilot.desktop` / `openai-api-key`), sin tocar la entrada de Deepgram. Cada campo enmascarado y no controlado se envía al proceso nativo solo para la acción de guardar y se limpia de inmediato; la app no vuelve a mostrar ninguna clave, no la devuelve por IPC, no la registra ni la almacena fuera de su entrada del Llavero. Cada estado comprueba solo si existe la entrada de esta app —sin recuperar la clave guardada— y muestra la fuente efectiva sin mostrar la clave: `DEEPGRAM_API_KEY` y `OPENAI_API_KEY` en el entorno son sobrescrituras claramente etiquetadas que tienen prioridad y nunca se importan automáticamente; un valor definido explícitamente vacío o solo con espacios se informa como sobrescritura inválida con indicaciones para corregirla o quitarla, y nunca recurre al Llavero. Si no existe, se usa la entrada guardada en el Llavero. Si falta la clave, es inválida o se deniega el acceso al Llavero, aparece un error estático antes de iniciar la captura sin respaldo silencioso; la captura local solo de medidor funciona sin clave ni recuperar una contraseña guardada. Si se desconoce la presencia en el Llavero (incluida una actualización rechazada o un fallo incierto al guardar/eliminar), guardar y eliminar quedan deshabilitados para no sobrescribir en silencio una entrada existente. [Estado de la credencial en Llavero](docs/STATUS.md#fc-0211--macos-keychain-credential-storage).

## Hoja de ruta

1. Micrófono y audio del sistema probados por separado y juntos en un Mac Intel.
2. Implementar controles de captura para producción, transcripción en tiempo real y traducción del inglés al español.
3. Permitir solicitar sugerencias breves de respuesta manualmente (primer MVP de FC-040 implementado; espera validación manual) y practicar la expresión oral de forma independiente.
4. Evaluar otras plataformas y la distribución después de probar dispositivos reales.

Consulta los [criterios de cada hito](docs/ROADMAP.md).

## Arquitectura y privacidad

Rust y Tauri 2 alojan una interfaz React 19 compilada con TypeScript estricto y Vite. Los recursos se empaquetan localmente. No hay servidor HTTP, cuentas ni telemetría. Solo existen conexiones salientes tras una acción/activación explícita: un WebSocket opcional a Deepgram mientras al menos una fuente con transcripción activada está en marcha, una solicitud HTTPS opcional solo de texto a OpenAI cuando un segmento final está listo para traducirse, y una solicitud HTTPS solo de texto a OpenAI únicamente cuando el usuario pulsa una acción de asistencia manual. La [arquitectura](docs/ARCHITECTURE.md) describe el procesamiento de audio nativo, la sesión de transcripción, el worker de traducción y el servicio de asistencia manual.

La captura es visible, consentida y controlada por el usuario, sin guardar grabaciones ni transcripciones. **Bring Your Own Key (BYOK):** la transcripción en vivo usa Deepgram, mientras que la traducción en vivo al español y la asistencia manual usan OpenAI con claves separadas (una clave de OpenAI para ambas funciones de OpenAI). Puedes guardar cada clave en la entrada propia de esta app en el Llavero de macOS o definir `DEEPGRAM_API_KEY`/`OPENAI_API_KEY` en el entorno como sobrescrituras claramente etiquetadas que tienen prioridad y nunca se importan automáticamente. El proceso Rust maneja las claves y nunca las devuelve al frontend, no las registra, no las incluye en URLs ni las almacena fuera de esas entradas del Llavero; el estado de la credencial solo comprueba si la entrada existe sin leer la contraseña. Le pagas directamente a Deepgram y a OpenAI por el consumo y aplican sus términos de procesamiento y retención. Sin activación/acción no se necesita clave, no se recupera una contraseña guardada ni se conecta con el proveedor. El audio sin procesar nunca pasa por IPC ni se envía a OpenAI; el contexto/entrada y los resultados de asistencia manual nunca se registran ni persisten.

## Desarrollo local (Mac Intel)

Necesitas Xcode con Command Line Tools y el SDK de macOS (compilación probada con Xcode 16.4 y SDK 15.5), rustup, Node 24.18.0 y pnpm 10.33.0. Consulta los [requisitos de Tauri](https://v2.tauri.app/start/prerequisites/) y la [evidencia local](docs/STATUS.md).

Clona el proyecto e instala Rust localmente. Define `RUSTUP_HOME` **en cada terminal nueva** desde la raíz. Conserva ambos archivos de bloqueo.

```sh
git clone https://github.com/fMoyano90/fluent-copilot.git
cd fluent-copilot
export RUSTUP_HOME="$PWD/.rustup-local"
rustup toolchain install 1.97.1 --profile minimal --component rustfmt,clippy --no-self-update
pnpm install --frozen-lockfile
pnpm check
```

Para transcripción en vivo, compila primero sin ninguna clave (`pnpm check` o `pnpm build`). Luego lanza el ejecutable ya compilado sin la variable de entorno y escribe tu clave en el campo enmascarado **Deepgram credential** de la app para guardarla explícitamente en el Llavero de macOS:

```sh
env -u DEEPGRAM_API_KEY ./src-tauri/target/debug/fluent-copilot
```

Como alternativa, entrega tu propia clave solo al ejecutable ya compilado mediante una lectura oculta de zsh como sobrescritura de entorno claramente etiquetada. Evita comandos `export` literales (historial de shell), pasar la clave a comandos de compilación (incluido `pnpm dev`, que compila el frontend) o guardarla en configuración del frontend. La app nunca importa automáticamente la sobrescritura de entorno al Llavero:

```zsh
read -s "DEEPGRAM_API_KEY?Deepgram API key (hidden): "; echo
DEEPGRAM_API_KEY="$DEEPGRAM_API_KEY" ./src-tauri/target/debug/fluent-copilot
```

Para la traducción al español, guarda tu propia clave de OpenAI en el campo enmascarado **OpenAI credential** de la app o entrégala solo al ejecutable ya compilado como sobrescritura de entorno etiquetada (nuevamente, nunca a comandos de compilación ni a `pnpm dev`):

```zsh
read -s "OPENAI_API_KEY?OpenAI API key (hidden): "; echo
OPENAI_API_KEY="$OPENAI_API_KEY" ./src-tauri/target/debug/fluent-copilot
```

Define ambas variables de entorno solo si usas ambas funciones. La misma clave de OpenAI habilita tanto la traducción en vivo opcional como la asistencia manual; la asistencia manual no necesita captura, transcripción ni traducción activas y envía texto solo cuando pulsas su botón de acción. La traducción queda deshabilitada salvo que su casilla por fuente esté marcada junto con la transcripción; ningún proveedor recibe contenido sin el inicio y la activación explícita de esa fuente o, para la asistencia manual, tu clic explícito.

`pnpm check` se detiene al primer error. Estos son sus pasos:

```sh
pnpm lint
pnpm test
pnpm build
cd src-tauri
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
cargo check --locked
cargo build --locked --features tauri/custom-protocol
cd ..
```

`pnpm build` ejecuta `pnpm typecheck` y `vite build`. Compila primero la interfaz para que Tauri incluya `dist/`. El ejecutable de depuración queda en `src-tauri/target/debug/fluent-copilot`. No se genera un instalador.

## Prueba manual

```sh
export RUSTUP_HOME="$PWD/.rustup-local"
pnpm dev
```

Se compilan los recursos estáticos y se ejecuta `tauri dev --no-dev-server`. Reinicia tras editar la interfaz. Deberías ver una ventana **Fluent Copilot** con **Ready to start. Version 0.1.0**. Un error o una verificación que nunca termina indican un fallo. Sal con Command-Q y comprueba que `echo $?` devuelva `0`.

Vitest simula IPC y mensajes del proveedor. Solo una ejecución manual con tu audio autorizado y tus claves Deepgram/OpenAI comprueba la WebView, los diálogos del Llavero, el WebSocket, las solicitudes HTTPS de traducción/asistencia, la captura y el cierre. Para transcripción, traducción y asistencia manual, compila sin claves y lanza el ejecutable en lugar de `pnpm dev`, usando los campos del Llavero con `env -u DEEPGRAM_API_KEY -u OPENAI_API_KEY` o las sobrescrituras de entorno con lectura oculta de zsh; sigue las [pruebas manuales de FC-021](docs/STATUS.md#fc-021--live-stt), las [pruebas del Llavero de FC-021.1](docs/STATUS.md#fc-0211--macos-keychain-credential-storage), las [pruebas de traducción de FC-030](docs/STATUS.md#fc-030--live-english-spanish-translation) y las [pruebas de asistencia manual de FC-040](docs/STATUS.md#fc-040--manual-response-suggestions-and-spanish-idea-to-english), y nunca uses audio/contenido confidencial ni pegues claves en registros o reportes.

## Contribuciones

Agradecemos reportes de errores, comentarios sobre accesibilidad y mejoras de documentación. Lee la [guía de contribución](CONTRIBUTING.md) y el [código de conducta](CODE_OF_CONDUCT.md). Informa las vulnerabilidades [en privado](SECURITY.md).

## Licencia

[GNU Affero General Public License v3.0 exclusivamente](LICENSE) (`AGPL-3.0-only`). La [plantilla de Tauri](https://github.com/tauri-apps/create-tauri-app) adaptada y su icono conservan su [aviso MIT](LICENSE-TAURI-MIT). Las dependencias mantienen sus propias licencias.
