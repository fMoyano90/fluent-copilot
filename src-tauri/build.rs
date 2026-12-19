fn main() -> Result<(), Box<dyn std::error::Error>> {
    let manifest = tauri_build::AppManifest::new().commands(&[
        "app_version",
        "speak_english",
        "stop_speech",
        "open_voice_settings",
        "set_capture",
        "audio_status",
        "reset_session",
        "microphone_inputs",
        "system_outputs",
        "credential_status",
        "save_deepgram_key",
        "delete_deepgram_key",
        "openai_credential_status",
        "save_openai_key",
        "delete_openai_key",
        "read_profile",
        "save_profile",
        "delete_profile",
        "request_assistance",
        "cancel_assistance",
        "request_coach",
        "cancel_coach",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))?;
    Ok(())
}
