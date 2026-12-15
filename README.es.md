# Fluent Copilot

**Rompe las barreras del idioma. Abre nuevas oportunidades.**

[English](README.md) · [Hoja de ruta](docs/ROADMAP.md) · [Cómo contribuir](CONTRIBUTING.md)

Fluent Copilot es un proyecto de escritorio de código abierto para profesionales que quieren comunicarse con más confianza en inglés. Nació de una dificultad común entre desarrolladores de Latinoamérica: explicar una decisión técnica en otro idioma mientras la conversación avanza.

Queremos ayudar a las personas a expresar sus propias ideas en el momento y a practicar después, para que cada vez necesiten menos asistencia.

> **Desarrollo inicial:** El mantenedor [validó la captura experimental de audio](docs/STATUS.md#fc-poc-001) en un Mac Intel. El prototipo requiere macOS 14.6 o posterior. La transcripción de inglés en vivo con Deepgram está implementada con activación explícita por fuente y espera validación manual; todavía no hay traducción, asistencia con IA ni instalador.

## Qué funciona hoy

Elige un micrófono en **Input device** y pulsa **Start microphone** para solicitar acceso y medir tu voz. Detén la captura antes de cambiar de dispositivo. Usa **Refresh inputs** tras reconectar un micrófono o cambiar los permisos. Se [verificaron la captura de micrófono y la recuperación en un Mac Intel](docs/STATUS.md#fc-010--microphone-capture).

En **Output device**, elige el dispositivo que reproduce tu audio autorizado y pulsa **Start system audio**. Usa audífonos. Se capturan todas las aplicaciones que reproducen audio en esa salida. Los dispositivos dúplex no son compatibles. Para cambiar de salida, detén la captura, pulsa **Refresh outputs**, selecciona otra salida y vuelve a iniciar. [Se verificaron la selección de salida y la recuperación en un Mac Intel](docs/STATUS.md#fc-011--system-audio-capture). El audio sin procesar nunca pasa por IPC.

La transcripción de inglés en vivo es opcional por fuente. Marca **Transcribe microphone/system audio with Deepgram (English)** antes de pulsar Start. La interfaz avisa que el audio de esa fuente se envía fuera del equipo a `wss://api.deepgram.com/v1/listen` bajo los términos de tu cuenta de Deepgram (con exclusión de mejora del modelo solicitada mediante `mip_opt_out=true`). Deja la casilla desmarcada para captura local solo de medidor; el audio nunca se envía si no activas la transcripción para esa fuente. El consentimiento es una intención de un solo uso por fuente: se consume en el intento de inicio de esa fuente (se limpia de inmediato incluso si falla al instante), premarcar ambas fuentes conserva la intención de la otra y, mientras está activa, la casilla refleja el estado remoto nativo; refrescar o cambiar de dispositivo limpia solo esa fuente. Mientras la transcripción remota está conectando, escuchando o reconectando, el estado de la fuente lo indica explícitamente. Para cambiar la opción debes detener la fuente. Sin la casilla marcada no se crea sesión con el proveedor, no se convierte PCM para envío ni se abre conexión de red.

Aparecen segmentos parciales y finales por fuente con la métrica **Transcript lag (interim)**, mientras Stop y el medidor permanecen encima de la transcripción acotada y desplazable; no se graba ni guarda audio ni transcripción. Stop cancela la transcripción directamente y con prontitud, sin enviar audio nuevo después de detenerse. El audio capturado antes de abrir la primera conexión (DNS/TLS/handshake) o durante una reconexión se descarta y cuenta como frames descartados en vez de reproducirse; los reintentos son acotados y pueden dejar un vacío en la transcripción. [Estado de FC-021](docs/STATUS.md#fc-021--live-stt).

## Hoja de ruta

1. Micrófono y audio del sistema probados por separado y juntos en un Mac Intel.
2. Implementar controles de captura para producción, transcripción en tiempo real y traducción del inglés al español.
3. Permitir solicitar sugerencias breves de respuesta y practicar la expresión oral de forma independiente.
4. Evaluar otras plataformas y la distribución después de probar dispositivos reales.

Consulta los [criterios de cada hito](docs/ROADMAP.md).

## Arquitectura y privacidad

Rust y Tauri 2 alojan una interfaz React 19 compilada con TypeScript estricto y Vite. Los recursos se empaquetan localmente. No hay servidor HTTP, cuentas ni telemetría. La única conexión saliente es un WebSocket opcional a Deepgram mientras al menos una fuente con transcripción activada está en marcha. La [arquitectura](docs/ARCHITECTURE.md) describe el procesamiento de audio nativo y la sesión de transcripción.

La captura es visible, consentida y controlada por el usuario, sin guardar grabaciones ni transcripciones. **Bring Your Own Key (BYOK):** la transcripción en vivo usa Deepgram y lee la clave solo desde la variable de entorno `DEEPGRAM_API_KEY` en el proceso Rust; nunca llega al frontend, no se registra ni se almacena en la app. Le pagas directamente a Deepgram por el consumo y aplican sus términos de procesamiento y retención. Sin activación y clave no se necesita ninguna clave ni se conecta con el proveedor. El audio sin procesar nunca pasa por IPC.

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

Para transcripción en vivo, compila primero sin la clave (`pnpm check` o `pnpm build`) y luego entrega tu propia clave solo al ejecutable ya compilado mediante una lectura oculta de zsh. Evita comandos `export` literales (historial de shell), pasar la clave a comandos de compilación (incluido `pnpm dev`, que compila el frontend) o guardarla en configuración del frontend:

```zsh
read -s "DEEPGRAM_API_KEY?Deepgram API key (hidden): "; echo
DEEPGRAM_API_KEY="$DEEPGRAM_API_KEY" ./src-tauri/target/debug/fluent-copilot
```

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

Vitest simula IPC y mensajes del proveedor. Solo una ejecución manual con tu audio autorizado y tu clave Deepgram comprueba la WebView, el WebSocket, la captura y el cierre. Para transcripción, compila sin la clave y lanza el ejecutable con la lectura oculta de zsh en lugar de `pnpm dev`; sigue las [pruebas manuales de FC-021](docs/STATUS.md#fc-021--live-stt) y nunca uses audio confidencial ni pegues claves en registros o reportes.

## Contribuciones

Agradecemos reportes de errores, comentarios sobre accesibilidad y mejoras de documentación. Lee la [guía de contribución](CONTRIBUTING.md) y el [código de conducta](CODE_OF_CONDUCT.md). Informa las vulnerabilidades [en privado](SECURITY.md).

## Licencia

[GNU Affero General Public License v3.0 exclusivamente](LICENSE) (`AGPL-3.0-only`). La [plantilla de Tauri](https://github.com/tauri-apps/create-tauri-app) adaptada y su icono conservan su [aviso MIT](LICENSE-TAURI-MIT). Las dependencias mantienen sus propias licencias.
