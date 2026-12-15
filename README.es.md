# Fluent Copilot

**Rompe las barreras del idioma. Abre nuevas oportunidades.**

[English](README.md) · [Hoja de ruta](docs/ROADMAP.md) · [Cómo contribuir](CONTRIBUTING.md)

Fluent Copilot es un proyecto de escritorio de código abierto para profesionales que quieren comunicarse con más confianza en inglés. Nació de una dificultad común entre desarrolladores de Latinoamérica: explicar una decisión técnica en otro idioma mientras la conversación avanza.

Queremos ayudar a las personas a expresar sus propias ideas en el momento y a practicar después, para que cada vez necesiten menos asistencia.

> **Desarrollo inicial:** El mantenedor [validó la captura experimental de audio](docs/STATUS.md#fc-poc-001) en un Mac Intel. El prototipo requiere macOS 14.6 o posterior. Todavía no hay transcripción, traducción, asistencia con IA ni instalador.

## Qué funciona hoy

Elige un micrófono en **Input device** y pulsa **Start microphone** para solicitar acceso y medir tu voz. Detén la captura antes de cambiar de dispositivo. Usa **Refresh inputs** tras reconectar un micrófono o cambiar los permisos. Se [verificaron la captura de micrófono y la recuperación en un Mac Intel](docs/STATUS.md#fc-010--microphone-capture).

En **Output device**, elige el dispositivo que reproduce tu audio autorizado y pulsa **Start system audio**. Usa audífonos. Se capturan todas las aplicaciones que reproducen audio en esa salida. Los dispositivos dúplex no son compatibles. Para cambiar de salida, detén la captura, pulsa **Refresh outputs**, selecciona otra salida y vuelve a iniciar. [Se verificaron la selección de salida y la recuperación en un Mac Intel](docs/STATUS.md#fc-011--system-audio-capture). El audio sin procesar nunca pasa por IPC.

## Hoja de ruta

1. Micrófono y audio del sistema probados por separado y juntos en un Mac Intel.
2. Implementar controles de captura para producción, transcripción en tiempo real y traducción del inglés al español.
3. Permitir solicitar sugerencias breves de respuesta y practicar la expresión oral de forma independiente.
4. Evaluar otras plataformas y la distribución después de probar dispositivos reales.

Consulta los [criterios de cada hito](docs/ROADMAP.md).

## Arquitectura y privacidad

Rust y Tauri 2 alojan una interfaz React 19 compilada con TypeScript estricto y Vite. Los recursos se empaquetan localmente. No hay servidor HTTP, cuentas, telemetría ni conexión a proveedores. La [arquitectura](docs/ARCHITECTURE.md) describe el futuro procesamiento de audio nativo y dónde podría utilizarse Tokio.

La futura captura deberá ser visible, consentida y controlada por el usuario, sin guardar grabaciones ni transcripciones por defecto. Planeamos adaptadores independientes y **Bring Your Own Key (BYOK)**: eliges un proveedor, usas tu propia clave y le pagas directamente por el consumo. El procesamiento en la nube podría enviar datos fuera del equipo y deberá informarse antes de usarlo. Hoy no necesitas ninguna clave.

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

Vitest simula el IPC. Solo la prueba manual comprueba la conexión real con la WebView y el cierre.

## Contribuciones

Agradecemos reportes de errores, comentarios sobre accesibilidad y mejoras de documentación. Lee la [guía de contribución](CONTRIBUTING.md) y el [código de conducta](CODE_OF_CONDUCT.md). Informa las vulnerabilidades [en privado](SECURITY.md).

## Licencia

[GNU Affero General Public License v3.0 exclusivamente](LICENSE) (`AGPL-3.0-only`). La [plantilla de Tauri](https://github.com/tauri-apps/create-tauri-app) adaptada y su icono conservan su [aviso MIT](LICENSE-TAURI-MIT). Las dependencias mantienen sus propias licencias.
