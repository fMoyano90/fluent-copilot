use std::{process::Stdio, sync::Mutex, time::Duration};
use tokio::{io::AsyncWriteExt, process::Command, sync::oneshot, time::timeout};

const FAILED: &str = "Playback unavailable";
const NO_VOICE: &str = "No English voice";

#[derive(Default)]
pub(crate) struct Speech(Mutex<Option<oneshot::Sender<()>>>);

impl Speech {
    pub(crate) fn stop(&self) {
        // Dropping the sender wakes the previous request, including during voice lookup.
        self.0.lock().unwrap_or_else(|e| e.into_inner()).take();
    }
}

fn english_voice(list: &str) -> Option<&str> {
    list.lines()
        .filter_map(|line| {
            let entry = line.split('#').next()?.trim();
            let (name, locale) = entry.rsplit_once(char::is_whitespace)?;
            (locale.starts_with("en_") && !name.trim().is_empty()).then_some(name.trim())
        })
        .min_by_key(|name| match *name {
            "Samantha" => 0,
            "Daniel" => 1,
            "Karen" | "Moira" | "Tessa" | "Rishi" | "Alex" => 2,
            _ => 3,
        })
}

async fn play(text: &str) -> Result<(), &'static str> {
    let list = Command::new("/usr/bin/say")
        .args(["-v", "?"])
        .kill_on_drop(true)
        .output()
        .await
        .map_err(|_| FAILED)?;
    if !list.status.success() {
        return Err(FAILED);
    }
    let voices = String::from_utf8_lossy(&list.stdout);
    let voice = english_voice(&voices).ok_or(NO_VOICE)?;
    // Keep untrusted speech out of process arguments and disable embedded speech commands.
    let mut child = Command::new("/usr/bin/say")
        .args(["-v", voice, "-f", "-"])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| FAILED)?;
    let mut input = child.stdin.take().ok_or(FAILED)?;
    input
        .write_all(text.replace('[', " ").as_bytes())
        .await
        .map_err(|_| FAILED)?;
    drop(input);
    child
        .wait()
        .await
        .map_err(|_| FAILED)?
        .success()
        .then_some(())
        .ok_or(FAILED)
}

#[tauri::command]
pub(crate) async fn speak_english(
    state: tauri::State<'_, Speech>,
    text: String,
) -> Result<(), &'static str> {
    if text.trim().is_empty() || text.chars().count() > 4096 {
        return Err(FAILED);
    }
    let (stop, stopped) = oneshot::channel();
    *state.0.lock().unwrap_or_else(|e| e.into_inner()) = Some(stop);
    tokio::select! {
        biased;
        _ = stopped => Ok(()),
        result = timeout(Duration::from_secs(600), play(&text)) => result.unwrap_or(Err(FAILED)),
    }
}

#[tauri::command]
pub(crate) fn stop_speech(state: tauri::State<'_, Speech>) {
    state.stop();
}

#[tauri::command]
pub(crate) async fn open_voice_settings() -> Result<(), &'static str> {
    Command::new("/usr/bin/open")
        .arg("x-apple.systempreferences:com.apple.Accessibility-Settings.extension?SpokenContent")
        .status()
        .await
        .map_err(|_| FAILED)?
        .success()
        .then_some(())
        .ok_or(FAILED)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chooses_english_by_locale_and_prefers_a_standard_voice() {
        let voices =
            "Otra es_CL # en_US\nAlbert en_US # Hi\nDaniel en_GB # Hi\nSamantha  en_US # Hi";
        assert_eq!(english_voice(voices), Some("Samantha"));
        assert_eq!(
            english_voice("Voice Name (UK)  en_GB # Hi"),
            Some("Voice Name (UK)")
        );
        assert_eq!(english_voice("Otra es_CL # en_US"), None);
    }
}
