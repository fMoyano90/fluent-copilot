#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(target_os = "macos")]
mod assistance;
#[cfg(target_os = "macos")]
mod audio;
#[cfg(target_os = "macos")]
mod coach;
#[cfg(target_os = "macos")]
mod credentials;
#[cfg(target_os = "macos")]
mod profile;
#[cfg(target_os = "macos")]
mod speech;
#[cfg(target_os = "macos")]
mod transcription;
#[cfg(target_os = "macos")]
mod translation;
#[cfg(target_os = "macos")]
mod usage;

// Tauri embeds Info.plist in dev mode only; the standalone spike also needs usage strings.
#[cfg(all(target_os = "macos", not(dev)))]
tauri::embed_plist::embed_info_plist!("../Info.plist");

#[cfg(target_os = "macos")]
use tauri::Manager;

#[tauri::command]
fn app_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

fn main() -> tauri::Result<()> {
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder
        .manage(audio::Capture::default())
        .manage(assistance::Assistance::default())
        .manage(coach::Coach::default())
        .manage(speech::Speech::default())
        .setup(|app| {
            app.state::<speech::Speech>().warm_voice_cache();
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_version,
            speech::speak_english,
            speech::stop_speech,
            speech::open_voice_settings,
            audio::microphone::microphone_inputs,
            audio::system::system_outputs,
            audio::set_capture,
            audio::audio_status,
            audio::reset_session,
            credentials::credential_status,
            credentials::save_deepgram_key,
            credentials::delete_deepgram_key,
            credentials::openai_credential_status,
            credentials::save_openai_key,
            credentials::delete_openai_key,
            profile::read_profile,
            profile::save_profile,
            profile::delete_profile,
            assistance::request_assistance,
            assistance::cancel_assistance,
            coach::request_coach,
            coach::cancel_coach
        ])
        .on_window_event(|window, event| {
            if matches!(
                event,
                tauri::WindowEvent::CloseRequested { .. } | tauri::WindowEvent::Destroyed
            ) {
                window.state::<assistance::Assistance>().shutdown();
                window.state::<coach::Coach>().shutdown();
                window.state::<speech::Speech>().shutdown();
                window.state::<audio::Capture>().shutdown();
            }
        });
    #[cfg(not(target_os = "macos"))]
    let builder = builder.invoke_handler(tauri::generate_handler![app_version]);
    builder
        .build(tauri::generate_context!())?
        .run(|_app, _event| {
            #[cfg(target_os = "macos")]
            if matches!(
                _event,
                tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit
            ) {
                _app.state::<assistance::Assistance>().shutdown();
                _app.state::<coach::Coach>().shutdown();
                _app.state::<speech::Speech>().shutdown();
                _app.state::<audio::Capture>().shutdown();
            }
        });
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn version_matches_the_three_numeric_cargo_components() {
        assert_eq!(
            super::app_version(),
            concat!(
                env!("CARGO_PKG_VERSION_MAJOR"),
                ".",
                env!("CARGO_PKG_VERSION_MINOR"),
                ".",
                env!("CARGO_PKG_VERSION_PATCH")
            )
        );
    }
}
