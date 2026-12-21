use std::{
    future::Future,
    process::Stdio,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use tokio::{
    io::AsyncWriteExt,
    process::Command,
    sync::{Mutex as AsyncMutex, oneshot},
    time::timeout,
};

const FAILED: &str = "Playback unavailable";
const NO_VOICE: &str = "No English voice";
const VOICE_PROBE_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Default)]
pub(crate) struct Speech {
    playback: Mutex<Playback>,
    // Async mutex deduplicates concurrent cold `/usr/bin/say -v ?` probes (warm-up vs first turn).
    voice_cache: Arc<AsyncMutex<Option<String>>>,
    warmed: AtomicBool,
}

#[derive(Default)]
struct Playback {
    latest: u64,
    stop: Option<oneshot::Sender<()>>,
}

impl Speech {
    fn begin(
        &self,
        request_id: u64,
        text: &str,
    ) -> Result<Option<oneshot::Receiver<()>>, &'static str> {
        if text.trim().is_empty() || text.chars().count() > 4096 {
            return Err(FAILED);
        }
        let mut state = self.playback.lock().unwrap_or_else(|e| e.into_inner());
        // Both starts and stops supersede older commands, regardless of IPC arrival order.
        if request_id <= state.latest {
            return Ok(None);
        }
        let (stop, stopped) = oneshot::channel();
        state.latest = request_id;
        state.stop = Some(stop);
        Ok(Some(stopped))
    }

    fn cancel(&self, request_id: u64) {
        let mut state = self.playback.lock().unwrap_or_else(|e| e.into_inner());
        if request_id >= state.latest {
            state.latest = request_id;
            state.stop.take();
        }
    }

    pub(crate) fn shutdown(&self) {
        self.cancel(u64::MAX);
    }

    /// Pre-resolves the preferred English voice once in the background so the first spoken turn
    /// does not pay the multi-second `/usr/bin/say -v ?` enumeration cost.
    pub(crate) fn warm_voice_cache(&self) {
        if self.warmed.swap(true, Ordering::SeqCst) {
            return;
        }
        let cache = Arc::clone(&self.voice_cache);
        tauri::async_runtime::spawn(async move {
            let mut guard = cache.lock().await;
            if guard.is_some() {
                return;
            }
            if let Ok(Ok(voice)) = timeout(VOICE_PROBE_TIMEOUT, probe_english_voice()).await {
                *guard = Some(voice);
            }
        });
    }

    async fn resolve_voice_with<P, PFut>(
        &self,
        probe: &mut P,
    ) -> Result<(String, bool), &'static str>
    where
        P: FnMut() -> PFut,
        PFut: Future<Output = Result<String, &'static str>>,
    {
        let mut guard = self.voice_cache.lock().await;
        if let Some(voice) = guard.as_ref() {
            return Ok((voice.clone(), true));
        }
        let voice = timeout(VOICE_PROBE_TIMEOUT, probe())
            .await
            .map_err(|_| FAILED)??;
        *guard = Some(voice.clone());
        Ok((voice, false))
    }

    async fn refresh_voice_with<P, PFut>(
        &self,
        failed_voice: &str,
        probe: &mut P,
    ) -> Result<String, &'static str>
    where
        P: FnMut() -> PFut,
        PFut: Future<Output = Result<String, &'static str>>,
    {
        let mut guard = self.voice_cache.lock().await;
        if guard.as_deref() == Some(failed_voice) {
            *guard = None;
        }
        if let Some(voice) = guard.as_ref() {
            return Ok(voice.clone());
        }
        let fresh = timeout(VOICE_PROBE_TIMEOUT, probe())
            .await
            .map_err(|_| FAILED)??;
        *guard = Some(fresh.clone());
        Ok(fresh)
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

async fn probe_english_voice() -> Result<String, &'static str> {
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
    english_voice(&voices).map(str::to_owned).ok_or(NO_VOICE)
}

async fn say_with_voice(voice: &str, text: &str) -> Result<(), &'static str> {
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

async fn play_with<P, PFut, S, SFut>(
    state: &Speech,
    text: &str,
    mut probe: P,
    mut say: S,
) -> Result<(), &'static str>
where
    P: FnMut() -> PFut,
    PFut: Future<Output = Result<String, &'static str>>,
    S: FnMut(String, String) -> SFut,
    SFut: Future<Output = Result<(), &'static str>>,
{
    let (voice, from_cache) = state.resolve_voice_with(&mut probe).await?;
    match say(voice.clone(), text.to_owned()).await {
        Ok(()) => Ok(()),
        Err(_) if from_cache => {
            let fresh = state.refresh_voice_with(&voice, &mut probe).await?;
            say(fresh, text.to_owned()).await
        }
        Err(error) => Err(error),
    }
}

async fn play(state: &Speech, text: &str) -> Result<(), &'static str> {
    play_with(state, text, probe_english_voice, |voice, text| async move {
        say_with_voice(&voice, &text).await
    })
    .await
}

#[tauri::command]
pub(crate) async fn speak_english(
    state: tauri::State<'_, Speech>,
    request_id: u64,
    text: String,
) -> Result<(), &'static str> {
    let Some(stopped) = state.begin(request_id, &text)? else {
        return Ok(());
    };
    tokio::select! {
        biased;
        _ = stopped => Ok(()),
        result = timeout(Duration::from_secs(600), play(&state, &text)) => result.unwrap_or(Err(FAILED)),
    }
}

#[tauri::command]
pub(crate) fn stop_speech(state: tauri::State<'_, Speech>, request_id: u64) {
    state.cancel(request_id);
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
    use std::sync::atomic::AtomicUsize;

    #[test]
    fn invalid_text_does_not_replace_playback() {
        let speech = Speech::default();
        let mut current = speech.begin(1, &"é".repeat(4096)).unwrap().unwrap();
        for text in [String::new(), "  ".into(), "é".repeat(4097)] {
            assert_eq!(speech.begin(2, &text).unwrap_err(), FAILED);
        }
        assert_eq!(current.try_recv(), Err(oneshot::error::TryRecvError::Empty));
    }

    #[test]
    fn stop_before_registration_blocks_late_start_but_not_the_next_request() {
        let speech = Speech::default();
        speech.cancel(2);
        assert!(speech.begin(2, "Late").unwrap().is_none());
        let mut current = speech.begin(3, "Next").unwrap().unwrap();
        speech.cancel(2);
        assert!(speech.begin(1, "Older").unwrap().is_none());
        assert_eq!(current.try_recv(), Err(oneshot::error::TryRecvError::Empty));
        speech.cancel(3);
        assert_eq!(
            current.try_recv(),
            Err(oneshot::error::TryRecvError::Closed)
        );
    }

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

    #[tokio::test]
    async fn cached_voice_failure_invalidates_and_reprobes_once() {
        let speech = Speech::default();
        *speech.voice_cache.lock().await = Some("RemovedVoice".into());
        let probes = AtomicUsize::new(0);
        let attempts = Mutex::new(Vec::<String>::new());

        let result = play_with(
            &speech,
            "Hello",
            || {
                let count = probes.fetch_add(1, Ordering::SeqCst);
                async move {
                    if count == 0 {
                        Ok("Daniel".into())
                    } else {
                        Err(NO_VOICE)
                    }
                }
            },
            |voice, _text| {
                attempts.lock().unwrap().push(voice.clone());
                async move {
                    if voice == "RemovedVoice" {
                        Err(FAILED)
                    } else {
                        Ok(())
                    }
                }
            },
        )
        .await;

        assert_eq!(result, Ok(()));
        assert_eq!(probes.load(Ordering::SeqCst), 1);
        assert_eq!(
            *attempts.lock().unwrap(),
            vec!["RemovedVoice".to_owned(), "Daniel".to_owned()]
        );
        assert_eq!(speech.voice_cache.lock().await.as_deref(), Some("Daniel"));
    }
}
