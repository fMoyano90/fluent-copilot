mod echo;
pub mod microphone;
pub mod system;

use crate::credentials;
use crate::transcription::Language;
use crate::transcription::{Cancel, Session as TranscriptionSession, TranscribePhase, Transcript};
use crate::translation::{TranslationPhase, TranslationSession, TranslationState};
use cpal::traits::{DeviceTrait, StreamTrait};
use rtrb::{Producer, RingBuffer};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    sync::{
        Arc, Condvar, Mutex,
        atomic::{AtomicU8, AtomicU64, Ordering::Relaxed},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

// Keep CoreAudio UIDs (which may include serial numbers) out of IPC.
fn device_key(id: &cpal::DeviceId) -> String {
    let digest = Sha256::new()
        .chain_update(b"fluent-copilot:device:")
        .chain_update(id.id().as_bytes())
        .finalize();
    let mut key = [0; 8];
    key.copy_from_slice(&digest[..8]);
    format!("{:016x}", u64::from_be_bytes(key))
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Mic,
    System,
}

#[derive(Clone, Copy, Default, PartialEq, Debug, Serialize)]
#[serde(rename_all = "lowercase")]
enum Phase {
    #[default]
    Idle,
    Starting,
    Running,
    Stalled,
    Stopping,
    Failed,
}

#[derive(Clone, Default, Serialize)]
pub struct Meter {
    session: u64,
    sequence: u64,
    elapsed_ms: u64,
    phase: Phase,
    input: Option<String>,
    output: Option<String>,
    rate: u32,
    channels: u16,
    peak: f32,
    signal_seen: bool,
    frames: u64,
    dropped: u64,
    error: Option<&'static str>,
}

impl Meter {
    fn observe(&mut self, level: f32, stalled: bool) {
        self.sequence += 1;
        self.peak = level;
        self.signal_seen |= level > 0.0;
        self.phase = if stalled {
            Phase::Stalled
        } else {
            Phase::Running
        };
    }

    fn start(&mut self) -> bool {
        if !matches!(self.phase, Phase::Idle | Phase::Failed) {
            return false;
        }
        *self = Self {
            session: self.session + 1,
            phase: Phase::Starting,
            ..Self::default()
        };
        true
    }

    fn stop(&mut self) {
        if matches!(
            self.phase,
            Phase::Starting | Phase::Running | Phase::Stalled
        ) {
            self.sequence += 1;
            self.phase = Phase::Stopping;
        }
    }

    fn finish(&mut self, result: Result<(), &'static str>) {
        self.sequence += 1;
        self.peak = 0.0;
        self.error = if self.phase == Phase::Stopping {
            None
        } else {
            result.err()
        };
        self.phase = if self.error.is_some() {
            Phase::Failed
        } else {
            Phase::Idle
        };
    }
}

#[derive(Default)]
struct Slot {
    meter: Arc<Mutex<Meter>>,
    transcript: Arc<Mutex<Transcript>>,
    translation: Arc<Mutex<TranslationState>>,
    cancel: Cancel,
    worker: Option<JoinHandle<()>>,
    pending_start: Option<u64>,
}

impl Slot {
    fn stop(&mut self) {
        self.pending_start = None;
        self.cancel.cancel();
        let session = {
            let mut status = self.meter.lock().unwrap_or_else(|e| e.into_inner());
            status.stop();
            status.session
        };
        self.transcript
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .stop(session);
        self.translation
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .stop(session);
        if let Some(worker) = &self.worker {
            worker.thread().unpark();
        }
    }

    fn start(
        &mut self,
        source: Source,
        selected: &str,
        language: Option<Language>,
        translate: bool,
        notifier: Notifier,
        run: impl FnOnce(
            &Mutex<Meter>,
            Arc<Mutex<Transcript>>,
            Cancel,
            &Notifier,
        ) -> Result<(), &'static str>
        + Send
        + 'static,
    ) -> Result<(), &'static str> {
        let mut status = self.meter.lock().map_err(|_| "Meter unavailable")?;
        if self.worker.is_some() || !matches!(status.phase, Phase::Idle | Phase::Failed) {
            return Err("Capture is already active or stopping.");
        }
        if !status.start() {
            return Err("Capture is already active or stopping.");
        }
        match source {
            Source::Mic => status.input = Some(selected.into()),
            Source::System => status.output = Some(selected.into()),
        }
        let cancel = Cancel::default();
        self.cancel = cancel.clone();
        let transcribe = language.is_some();
        let translate = transcribe && translate;
        {
            let mut state = self
                .transcript
                .lock()
                .map_err(|_| "Transcript unavailable")?;
            state.start_session(status.session);
            state.diarize = transcribe && matches!(source, Source::System);
            state.language = language.unwrap_or_default();
            if transcribe {
                // Enabled state exists synchronously before worker creation.
                state.begin(status.session);
            }
        }
        {
            let mut state = self
                .translation
                .lock()
                .map_err(|_| "Translation unavailable")?;
            state.start_session(status.session, translate);
        }
        let session = status.session;
        let meter = Arc::clone(&self.meter);
        let transcript = Arc::clone(&self.transcript);
        let translation = Arc::clone(&self.translation);
        let worker_notifier = notifier.clone();
        let worker_cancel = cancel.clone();
        let worker = thread::Builder::new().spawn(move || {
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                run(
                    &meter,
                    Arc::clone(&transcript),
                    worker_cancel,
                    &worker_notifier,
                )
            }))
            .unwrap_or(Err("Audio worker stopped unexpectedly. Restart capture."));
            {
                let mut status = meter.lock().unwrap_or_else(|e| e.into_inner());
                status.finish(result);
            }
            {
                let mut state = transcript.lock().unwrap_or_else(|e| e.into_inner());
                if matches!(
                    state.phase,
                    TranscribePhase::Connecting
                        | TranscribePhase::Listening
                        | TranscribePhase::Reconnecting
                ) {
                    state.fail(session, "Transcription stopped unexpectedly.");
                }
            }
            {
                let mut state = translation.lock().unwrap_or_else(|e| e.into_inner());
                if state.phase == TranslationPhase::Active {
                    state.fail_terminal(session, "Translation stopped unexpectedly.");
                }
            }
            worker_notifier.signal();
        });
        match worker {
            Ok(handle) => {
                self.worker = Some(handle);
                drop(status);
                notifier.signal();
            }
            Err(_) => {
                cancel.cancel();
                status.finish(Err("Could not start audio worker."));
                if transcribe {
                    self.transcript
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .fail(session, "Could not start audio worker.");
                }
                if translate {
                    self.translation
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .fail_terminal(session, "Could not start audio worker.");
                }
                drop(status);
                notifier.signal();
            }
        }
        Ok(())
    }
}

#[derive(Default)]
struct Changes {
    version: u64,
    closing: bool,
}

#[derive(Clone, Default)]
pub(crate) struct Notifier(Arc<(Mutex<Changes>, Condvar)>);

impl Notifier {
    pub(crate) fn signal(&self) {
        self.update(false);
    }

    fn close(&self) {
        self.update(true);
    }

    fn update(&self, closing: bool) {
        let (lock, changed) = &*self.0;
        let mut changes = lock.lock().unwrap_or_else(|e| e.into_inner());
        changes.version = changes.version.wrapping_add(1);
        changes.closing |= closing;
        changed.notify_all();
    }

    fn version(&self) -> u64 {
        self.0.0.lock().unwrap_or_else(|e| e.into_inner()).version
    }

    fn wait_for_change(&self, seen: u64, timeout: Duration) {
        let (lock, changed) = &*self.0;
        let changes = lock.lock().unwrap_or_else(|e| e.into_inner());
        let _ = changed
            .wait_timeout_while(changes, timeout, |changes| {
                !changes.closing && changes.version == seen
            })
            .unwrap_or_else(|e| e.into_inner());
    }
}

#[derive(Default)]
struct Sessions {
    slots: [Slot; 2],
    closing: bool,
    next_token: u64,
}

const START_PENDING: &str = "Capture start is already in progress.";
const JOIN_FAILED: &str = "Could not wait for the previous capture worker.";

fn validate_opt_ins(
    source: Source,
    transcribe: bool,
    translate: TranslationChoice,
) -> Result<(), &'static str> {
    if translate.enabled() && !transcribe {
        return Err("Translation requires transcription for this source.");
    }
    if matches!((source, translate), (Source::Mic, TranslationChoice::Live)) {
        return Err("Live translation requires system audio.");
    }
    Ok(())
}

enum StartStep {
    JoinWorker(JoinHandle<()>),
    Started,
    Cancelled,
}

#[derive(Default)]
pub struct Capture {
    echo: Arc<Mutex<echo::Pair>>,
    sessions: Mutex<Sessions>,
    notifier: Notifier,
}

#[derive(Serialize)]
pub struct AudioEvent {
    source: Source,
    meter: Meter,
    transcription: Transcript,
    translation: TranslationState,
}

fn selection<'a>(
    source: Source,
    input: Option<&'a str>,
    output: Option<&'a str>,
) -> Result<&'a str, &'static str> {
    match (source, input, output) {
        (Source::Mic, Some(id), None) | (Source::System, None, Some(id))
            if id.len() == 16 && id.bytes().all(|b| b.is_ascii_hexdigit()) =>
        {
            Ok(id)
        }
        _ => Err("Select a valid device for this source."),
    }
}

impl Capture {
    pub fn shutdown(&self) {
        let workers: Vec<_> = {
            let mut sessions = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
            sessions.closing = true;
            self.notifier.close();
            let mut workers = Vec::new();
            for slot in &mut sessions.slots {
                slot.stop();
                if let Some(worker) = slot.worker.take() {
                    workers.push(worker);
                }
            }
            workers
        };
        for worker in workers {
            let _ = worker.join();
        }
    }

    fn stop_source(&self, source: Source) -> Result<(), &'static str> {
        let mut sessions = self.sessions.lock().map_err(|_| "Controls unavailable")?;
        if sessions.closing {
            return Err("Window closing");
        }
        sessions.slots[source as usize].stop();
        drop(sessions);
        self.notifier.signal();
        Ok(())
    }

    fn reserve_start(&self, source: Source) -> Result<u64, &'static str> {
        let mut sessions = self.sessions.lock().map_err(|_| "Controls unavailable")?;
        if sessions.closing {
            return Err("Window closing");
        }
        if sessions.slots[source as usize].pending_start.is_some() {
            return Err(START_PENDING);
        }
        let phase = sessions.slots[source as usize]
            .meter
            .lock()
            .map_err(|_| "Meter unavailable")?
            .phase;
        if !matches!(phase, Phase::Idle | Phase::Failed) {
            return Err("Capture is already active or stopping.");
        }
        let token = sessions.next_token.wrapping_add(1);
        sessions.next_token = token;
        sessions.slots[source as usize].pending_start = Some(token);
        Ok(token)
    }

    fn release_start(&self, source: Source, token: u64) {
        let mut sessions = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        let slot = &mut sessions.slots[source as usize];
        if slot.pending_start == Some(token) {
            slot.pending_start = None;
        }
    }

    fn handle_join_result(
        &self,
        source: Source,
        token: u64,
        joined: bool,
    ) -> Result<(), &'static str> {
        if joined {
            Ok(())
        } else {
            self.release_start(source, token);
            Err(JOIN_FAILED)
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn start_reserved(
        &self,
        source: Source,
        selected: &str,
        transcribe: bool,
        translate: TranslationChoice,
        language: Language,
        token: u64,
        key: &mut Option<String>,
        openai_key: &mut Option<String>,
    ) -> Result<StartStep, &'static str> {
        let mut sessions = self.sessions.lock().map_err(|_| "Controls unavailable")?;
        if sessions.closing {
            let slot = &mut sessions.slots[source as usize];
            if slot.pending_start == Some(token) {
                slot.pending_start = None;
            }
            return Err("Window closing");
        }
        let slot = &mut sessions.slots[source as usize];
        if slot.pending_start != Some(token) {
            return Ok(StartStep::Cancelled);
        }
        let phase = slot.meter.lock().map_err(|_| "Meter unavailable")?.phase;
        if !matches!(phase, Phase::Idle | Phase::Failed) {
            slot.pending_start = None;
            return Err("Capture is already active or stopping.");
        }
        if let Some(worker) = slot.worker.take() {
            return Ok(StartStep::JoinWorker(worker));
        }
        let worker_key = key.take();
        let worker_openai_key = openai_key.take();
        let key_device = selected.to_owned();
        let echo = Arc::clone(&self.echo);
        let translation = Arc::clone(&slot.translation);
        let result = slot.start(
            source,
            selected,
            transcribe.then_some(language),
            translate.enabled(),
            self.notifier.clone(),
            move |meter, transcript, cancel, notifier| {
                measure(
                    echo,
                    source,
                    &key_device,
                    transcribe,
                    translate,
                    worker_key,
                    worker_openai_key,
                    meter,
                    transcript,
                    translation,
                    cancel,
                    notifier,
                )
            },
        );
        if slot.pending_start == Some(token) {
            slot.pending_start = None;
        }
        result?;
        Ok(StartStep::Started)
    }

    fn start_is_pending(&self, source: Source, token: u64) -> bool {
        let Ok(sessions) = self.sessions.lock() else {
            return false;
        };
        !sessions.closing && sessions.slots[source as usize].pending_start == Some(token)
    }
}

// Keep the original boolean IPC contract: true selects English.
#[derive(Deserialize)]
#[serde(untagged)]
pub(crate) enum TranscriptionChoice {
    Enabled(bool),
    Language(Language),
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum TranslationChoice {
    Live,
    #[serde(untagged)]
    Finals(bool),
}

impl TranslationChoice {
    fn enabled(self) -> bool {
        !matches!(self, Self::Finals(false))
    }
}

#[tauri::command]
pub async fn set_capture(
    state: tauri::State<'_, Capture>,
    source: Source,
    active: bool,
    input: Option<String>,
    output: Option<String>,
    transcribe: Option<TranscriptionChoice>,
    translate: Option<TranslationChoice>,
) -> Result<(), &'static str> {
    if !active {
        return state.stop_source(source);
    }
    let (transcribe, language) = match transcribe {
        Some(TranscriptionChoice::Language(language)) => (true, language),
        Some(TranscriptionChoice::Enabled(enabled)) => (enabled, Language::En),
        None => (false, Language::En),
    };
    let translate = translate.unwrap_or(TranslationChoice::Finals(false));
    validate_opt_ins(source, transcribe, translate)?;
    let selected = selection(source, input.as_deref(), output.as_deref())?.to_owned();
    let token = state.reserve_start(source)?;
    let mut key = if transcribe {
        match credentials::resolve_for_start().await {
            Ok(key) => Some(key),
            Err(error) => {
                state.release_start(source, token);
                return Err(error);
            }
        }
    } else {
        None
    };
    if !state.start_is_pending(source, token) {
        return Ok(());
    }
    let mut openai_key = if translate.enabled() {
        match credentials::resolve_openai_for_start().await {
            Ok(key) => Some(key),
            Err(error) => {
                state.release_start(source, token);
                return Err(error);
            }
        }
    } else {
        None
    };
    loop {
        match state.start_reserved(
            source,
            &selected,
            transcribe,
            translate,
            language,
            token,
            &mut key,
            &mut openai_key,
        )? {
            StartStep::Started | StartStep::Cancelled => return Ok(()),
            StartStep::JoinWorker(worker) => {
                // Join a finished worker off the async/UI runtime and outside locks.
                let joined = tauri::async_runtime::spawn_blocking(move || {
                    let _ = worker.join();
                })
                .await
                .is_ok();
                state.handle_join_result(source, token, joined)?;
            }
        }
    }
}

#[tauri::command]
pub async fn reset_session(
    state: tauri::State<'_, Capture>,
) -> Result<[AudioEvent; 2], &'static str> {
    state.reset()
}

impl Capture {
    fn reset(&self) -> Result<[AudioEvent; 2], &'static str> {
        let sessions = self.sessions.lock().map_err(|_| "Controls unavailable")?;
        for slot in &sessions.slots {
            let mut transcript = slot
                .transcript
                .lock()
                .map_err(|_| "Transcript unavailable")?;
            let mut translation = slot
                .translation
                .lock()
                .map_err(|_| "Translation unavailable")?;
            transcript.clear_conversation();
            translation.clear_conversation(transcript.sequence);
        }
        self.notifier.signal();
        sessions.snapshot()
    }
}

#[tauri::command]
pub async fn audio_status(
    state: tauri::State<'_, Capture>,
    wait: bool,
) -> Result<[AudioEvent; 2], &'static str> {
    if wait {
        let notifier = state.notifier.clone();
        let seen = notifier.version();
        tauri::async_runtime::spawn_blocking(move || {
            notifier.wait_for_change(seen, Duration::from_millis(500));
        })
        .await
        .map_err(|_| "Audio updates unavailable")?;
    }
    let sessions = state.sessions.lock().map_err(|_| "Controls unavailable")?;
    sessions.snapshot()
}

impl Sessions {
    fn snapshot(&self) -> Result<[AudioEvent; 2], &'static str> {
        let read = |source: Source| -> Result<AudioEvent, &'static str> {
            let meter = self.slots[source as usize]
                .meter
                .lock()
                .map(|m| m.clone())
                .map_err(|_| "Meter unavailable")?;
            let transcription = self.slots[source as usize]
                .transcript
                .lock()
                .map(|t| t.clone())
                .map_err(|_| "Transcript unavailable")?;
            let translation = self.slots[source as usize]
                .translation
                .lock()
                .map(|t| t.clone())
                .map_err(|_| "Translation unavailable")?;
            Ok(AudioEvent {
                source,
                meter,
                transcription,
                translation,
            })
        };
        Ok([read(Source::Mic)?, read(Source::System)?])
    }
}

fn device_error(error: cpal::Error) -> &'static str {
    match error.kind() {
        cpal::ErrorKind::PermissionDenied => "Permission denied. Check Privacy & Security.",
        cpal::ErrorKind::DeviceNotAvailable => "Device unavailable. Check your default device.",
        cpal::ErrorKind::DeviceBusy => "Device busy. Close other audio apps and retry.",
        cpal::ErrorKind::UnsupportedConfig => "Unsupported format. Choose another device.",
        _ => "CoreAudio failed. Check permissions and the default device format.",
    }
}

fn enqueue(queue: &mut Producer<f32>, data: &[f32], channels: usize, dropped: &AtomicU64) {
    // Keep channels aligned: drop the entire incoming block on overflow.
    if queue.push_entire_slice(data).is_err() {
        dropped.fetch_add((data.len() / channels) as u64, Relaxed);
    }
}

fn peak(samples: &[f32]) -> f32 {
    samples
        .iter()
        .fold(0.0_f32, |max, sample| max.max(sample.abs()))
        .min(1.0)
}

fn stalled(
    source: Source,
    last_data: &mut Instant,
    samples: usize,
    now: Instant,
) -> Result<bool, &'static str> {
    // Silent PCM is valid input. Only missing callbacks advance the timeout.
    if samples > 0 {
        *last_data = now;
    }
    let gap = now.duration_since(*last_data);
    if matches!(source, Source::Mic) && gap >= Duration::from_secs(5) {
        return Err("No microphone frames for 5 seconds. Reconnect or select another input.");
    }
    Ok(gap >= Duration::from_secs(2))
}

#[allow(clippy::too_many_arguments)]
fn measure(
    echo: Arc<Mutex<echo::Pair>>,
    source: Source,
    selected: &str,
    transcribe: bool,
    translate: TranslationChoice,
    key: Option<String>,
    openai_key: Option<String>,
    meter: &Mutex<Meter>,
    transcript: Arc<Mutex<Transcript>>,
    translation_state: Arc<Mutex<TranslationState>>,
    cancel: Cancel,
    notifier: &Notifier,
) -> Result<(), &'static str> {
    if cancel.is_cancelled()
        || meter.lock().map_err(|_| "Meter unavailable")?.phase == Phase::Stopping
    {
        return Ok(());
    }
    let host = cpal::default_host();
    let device = match source {
        Source::Mic => {
            let Some(device) = microphone::open(&host, selected, meter)? else {
                return Ok(());
            };
            device
        }
        Source::System => system::open(&host, selected)?,
    };
    // CPAL only selects its CoreAudio process tap on output-only devices.
    let has_input = device
        .supported_input_configs()
        .map_err(device_error)?
        .next()
        .is_some();
    let config = match source {
        Source::Mic if has_input => device.default_input_config(),
        Source::Mic => return Err("Selected microphone has no input."),
        Source::System => {
            system::require_output_only(has_input)?;
            device.default_output_config()
        }
    }
    .map_err(device_error)?;
    let rate = config.sample_rate();
    let channels = config.channels();
    if !(8000..=192000).contains(&rate) || !(1..=8).contains(&channels) {
        return Err("Unsupported sample rate or channel count.");
    }
    let width = usize::from(channels);
    let (mut tx, mut rx) = RingBuffer::new(rate as usize / 4 * width);
    let drops = Arc::new(AtomicU64::new(0));
    let overflow = Arc::clone(&drops);
    let failed = Arc::new(AtomicU8::new(0));
    let fault = Arc::clone(&failed);
    let stream_error = |error| match source {
        Source::Mic => device_error(error),
        Source::System => system::stream_error(error),
    };
    let stream = device
        .build_input_stream(
            config.into(),
            move |data: &[f32], _| enqueue(&mut tx, data, width, &overflow),
            move |error| {
                fault.store(
                    match error.kind() {
                        cpal::ErrorKind::DeviceNotAvailable | cpal::ErrorKind::DeviceChanged => 1,
                        cpal::ErrorKind::PermissionDenied => 2,
                        _ => 3,
                    },
                    Relaxed,
                )
            },
            Some(Duration::from_secs(2)),
        )
        .map_err(stream_error)?;
    if cancel.is_cancelled()
        || meter.lock().map_err(|_| "Meter unavailable")?.phase == Phase::Stopping
    {
        return Ok(());
    }
    stream.play().map_err(stream_error)?;
    if cancel.is_cancelled()
        || meter.lock().map_err(|_| "Meter unavailable")?.phase == Phase::Stopping
    {
        return Ok(());
    }
    let session = meter.lock().map_err(|_| "Meter unavailable")?.session;
    let mut translation = if transcribe && translate.enabled() {
        let language = transcript
            .lock()
            .map_err(|_| "Transcript unavailable")?
            .language;
        TranslationSession::start_with_key(
            session,
            language,
            Arc::clone(&translation_state),
            notifier.clone(),
            cancel.clone(),
            openai_key.ok_or(credentials::OPENAI_KEY_MISSING),
        )
    } else {
        None
    };
    let translation_sink = translation
        .as_mut()
        .and_then(|worker| worker.sink(matches!(translate, TranslationChoice::Live)));
    let transcription = if transcribe {
        TranscriptionSession::start_with_key(
            session,
            rate,
            Arc::clone(&transcript),
            notifier.clone(),
            cancel.clone(),
            key.ok_or(credentials::KEY_MISSING),
            translation_sink,
        )
    } else {
        None
    };
    let mut echo = if transcription.is_some() {
        Some(echo::Stream::attach(echo, source, rate)?)
    } else {
        None
    };
    let started = Instant::now();
    let mut last_notification = started;
    let mut last_data = started;
    let mut last_access_check = last_data;
    let mut conversation = 0;
    loop {
        thread::park_timeout(Duration::from_millis(if transcribe { 20 } else { 100 }));
        if cancel.is_cancelled() {
            break;
        }
        if last_access_check.elapsed() >= Duration::from_secs(1) {
            match source {
                Source::Mic => microphone::verify_access()?,
                Source::System => system::verify_route(&device, selected, rate, channels)?,
            }
            last_access_check = Instant::now();
        }
        let mut processing = Ok(());
        let next = transcription
            .as_ref()
            .map_or(0, TranscriptionSession::conversation);
        // The ring buffer and echo lookahead can straddle a clear. Discard that batch only.
        let clearing = next != conversation;
        if clearing && let Some(filter) = &mut echo {
            filter.clear_pending();
        }
        conversation = next;
        let (count, level) = drain_with(&mut rx, |samples| {
            if !clearing
                && !samples.is_empty()
                && let (Some(session), Some(filter)) = (&transcription, &mut echo)
            {
                match filter.process(samples, width) {
                    Ok((pcm, channels)) => session.push_samples(pcm, channels, conversation),
                    Err(error) => processing = Err(error),
                }
            }
        })?;
        processing?;
        let mut status = meter.lock().map_err(|_| "Meter unavailable")?;
        if status.phase == Phase::Stopping {
            break;
        }
        status.rate = rate;
        status.channels = channels;
        status.dropped = drops.load(Relaxed);
        match failed.load(Relaxed) {
            0 => (),
            1 => {
                return Err(
                    "Device disconnected or changed. Check the device and restart capture.",
                );
            }
            2 if matches!(source, Source::System) => return Err(system::DENIED),
            2 => return Err("Access revoked. Check Privacy & Security and restart capture."),
            _ => return Err("Stream interrupted. Check permissions and reconnect the device."),
        }
        let now = Instant::now();
        status.elapsed_ms = now.duration_since(started).as_millis() as u64;
        status.frames += (count / width) as u64;
        status.observe(level, stalled(source, &mut last_data, count, now)?);
        drop(status);
        if now.duration_since(last_notification) >= Duration::from_millis(100) {
            notifier.signal();
            last_notification = now;
        }
    }
    Ok(())
}

fn drain_with(
    rx: &mut rtrb::Consumer<f32>,
    mut on_samples: impl FnMut(&[f32]),
) -> Result<(usize, f32), &'static str> {
    let count = rx.slots();
    let chunk = rx.read_chunk(count).map_err(|_| "Audio queue error.")?;
    let (left, right) = chunk.as_slices();
    let level = peak(left).max(peak(right));
    on_samples(left);
    on_samples(right);
    chunk.commit_all();
    Ok((count, level))
}

#[cfg(test)]
fn drain(rx: &mut rtrb::Consumer<f32>) -> Result<(usize, f32), &'static str> {
    drain_with(rx, |_| {})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn synthetic_stereo_wraps_recovers_from_overflow_and_drains_once() {
        let (mut tx, mut rx) = RingBuffer::new(8);
        let dropped = AtomicU64::new(0);
        enqueue(&mut tx, &[0.0; 6], 2, &dropped);
        assert_eq!(drain(&mut rx), Ok((6, 0.0)));
        // The strongest sample is on the other side of the ring boundary.
        enqueue(&mut tx, &[0.25, 0.0, 0.0, -0.75], 2, &dropped);
        enqueue(&mut tx, &[1.0; 6], 2, &dropped);
        assert_eq!(dropped.load(Relaxed), 3);
        assert_eq!(drain(&mut rx), Ok((4, 0.75)));
        assert_eq!(drain(&mut rx), Ok((0, 0.0)));
        enqueue(&mut tx, &[-0.5, 0.0], 2, &dropped);
        assert_eq!(drain(&mut rx), Ok((2, 0.5)));
    }

    #[test]
    fn drain_forwards_the_same_pcm_when_transcription_is_opted_in() {
        let (mut tx, mut rx) = RingBuffer::new(4);
        let dropped = AtomicU64::new(0);
        enqueue(&mut tx, &[0.25, -0.5], 1, &dropped);
        let mut seen = Vec::new();
        let result = drain_with(&mut rx, |samples| seen.extend_from_slice(samples));
        assert_eq!(result, Ok((2, 0.5)));
        assert_eq!(seen, vec![0.25, -0.5]);
        assert_eq!(drain_with(&mut rx, |_| {}), Ok((0, 0.0)));
    }

    #[test]
    fn system_start_requires_exactly_one_output_and_no_microphone() {
        let key = Some("0123456789abcdef");
        assert_eq!(selection(Source::System, None, key), Ok("0123456789abcdef"));
        assert!(selection(Source::System, None, None).is_err());
        assert!(selection(Source::System, key, None).is_err());
        assert!(selection(Source::System, key, key).is_err());
        assert!(selection(Source::System, None, Some("default")).is_err());
        assert!(selection(Source::Mic, None, key).is_err());
    }

    #[test]
    fn starting_a_session_wakes_waiters_before_any_samples() {
        let capture = Capture::default();
        let seen = capture.notifier.version();
        let (release, gate) = std::sync::mpsc::sync_channel(1);
        let mut sessions = capture.sessions.lock().unwrap();
        let slot = &mut sessions.slots[0];
        slot.start(
            Source::Mic,
            "mic",
            None,
            false,
            capture.notifier.clone(),
            move |_, _, _, _| {
                let _ = gate.recv();
                Err("lost")
            },
        )
        .unwrap();
        assert!(capture.notifier.version() > seen);
        assert_eq!(slot.meter.lock().unwrap().phase, Phase::Starting);
        let state = slot.transcript.lock().unwrap();
        assert_eq!(state.session, 1);
        assert_eq!(state.phase, TranscribePhase::Off);
        drop(state);
        release.send(()).unwrap();
        slot.worker.take().unwrap().join().unwrap();
        assert_eq!(slot.meter.lock().unwrap().phase, Phase::Failed);
    }

    #[test]
    fn multiple_waiters_sleep_until_a_change_and_all_wake() {
        let notifier = Notifier::default();
        let seen = notifier.version();
        let (ready_tx, ready_rx) = std::sync::mpsc::channel();
        let (done_tx, done_rx) = std::sync::mpsc::channel();
        let waiters: Vec<_> = (0..2)
            .map(|_| {
                let notifier = notifier.clone();
                let ready_tx = ready_tx.clone();
                let done_tx = done_tx.clone();
                thread::spawn(move || {
                    ready_tx.send(()).unwrap();
                    notifier.wait_for_change(seen, Duration::from_secs(2));
                    done_tx.send(()).unwrap();
                })
            })
            .collect();
        for _ in 0..2 {
            ready_rx.recv_timeout(Duration::from_secs(1)).unwrap();
        }
        assert!(done_rx.recv_timeout(Duration::from_millis(50)).is_err());
        notifier.signal();
        for _ in 0..2 {
            done_rx.recv_timeout(Duration::from_secs(1)).unwrap();
        }
        for waiter in waiters {
            waiter.join().unwrap();
        }
    }

    #[test]
    fn simultaneous_failures_are_visible_to_a_waiting_reader() {
        let capture = Capture::default();
        let notifier = capture.notifier.clone();
        let barrier = Arc::new(std::sync::Barrier::new(3));
        {
            let mut sessions = capture.sessions.lock().unwrap();
            for (slot, source) in sessions.slots.iter_mut().zip([Source::Mic, Source::System]) {
                let barrier = Arc::clone(&barrier);
                slot.start(
                    source,
                    "test",
                    None,
                    false,
                    notifier.clone(),
                    move |_, _, _, _| {
                        barrier.wait();
                        Err("lost")
                    },
                )
                .unwrap();
            }
        }
        let seen = notifier.version();
        let reader_notifier = notifier.clone();
        let reader = thread::spawn(move || {
            let started = Instant::now();
            reader_notifier.wait_for_change(seen, Duration::from_secs(2));
            started.elapsed()
        });
        thread::sleep(Duration::from_millis(30));
        barrier.wait();
        let mut sessions = capture.sessions.lock().unwrap();
        for slot in &mut sessions.slots {
            slot.worker.take().unwrap().join().unwrap();
        }
        assert!(reader.join().unwrap() < Duration::from_secs(1));
        let [mic, system] = sessions.snapshot().unwrap();
        for event in [mic, system] {
            assert_eq!(event.meter.session, 1);
            assert_eq!(event.meter.phase, Phase::Failed);
            assert_eq!(event.meter.error, Some("lost"));
            assert_eq!(event.transcription.session, 1);
            assert_eq!(event.transcription.phase, TranscribePhase::Off);
        }
    }

    #[test]
    fn output_failure_and_restart_leave_microphone_running() {
        let mut mic = Slot::default();
        let mut system = Slot::default();
        let notifier = Notifier::default();
        let (ready, signal) = std::sync::mpsc::sync_channel(1);
        mic.start(
            Source::Mic,
            "mic",
            None,
            false,
            notifier.clone(),
            move |meter, _, _, _| {
                meter.lock().unwrap().observe(0.4, false);
                ready.send(()).unwrap();
                while meter.lock().unwrap().phase != Phase::Stopping {
                    thread::park_timeout(Duration::from_millis(100));
                }
                Ok(())
            },
        )
        .unwrap();
        signal.recv_timeout(Duration::from_secs(2)).unwrap();
        system
            .start(
                Source::System,
                "one",
                None,
                false,
                notifier.clone(),
                |_, _, _, _| Err(system::DENIED),
            )
            .unwrap();
        system.worker.take().unwrap().join().unwrap();
        assert_eq!(system.meter.lock().unwrap().phase, Phase::Failed);
        system
            .start(
                Source::System,
                "two",
                None,
                false,
                notifier,
                |_, _, _, _| Ok(()),
            )
            .unwrap();
        system.worker.take().unwrap().join().unwrap();
        let output = system.meter.lock().unwrap();
        assert_eq!(output.output.as_deref(), Some("two"));
        assert_eq!(output.session, 2);
        assert!(output.input.is_none() && output.error.is_none());
        drop(output);
        assert_eq!(system.transcript.lock().unwrap().session, 2);
        assert_eq!(mic.meter.lock().unwrap().phase, Phase::Running);
        mic.stop();
        mic.worker.take().unwrap().join().unwrap();
        assert_eq!(mic.meter.lock().unwrap().phase, Phase::Idle);
    }

    #[test]
    fn silent_pcm_resets_the_microphone_timeout_but_missing_frames_do_not() {
        let mut last = Instant::now();
        let silent = [0.0_f32; 128];
        let now = last + Duration::from_secs(6);
        assert_eq!(
            stalled(Source::Mic, &mut last, silent.len(), now),
            Ok(false)
        );
        assert_eq!(
            stalled(Source::Mic, &mut last, 0, now + Duration::from_secs(2)),
            Ok(true)
        );
        let later = now + Duration::from_secs(5);
        assert!(stalled(Source::Mic, &mut last, 0, later).is_err());
        assert_eq!(stalled(Source::System, &mut last, 0, later), Ok(true));
    }

    #[test]
    fn new_session_clears_both_sources_without_stopping_capture() {
        let capture = Capture::default();
        {
            let sessions = capture.sessions.lock().unwrap();
            for slot in &sessions.slots {
                let mut meter = slot.meter.lock().unwrap();
                meter.start();
                meter.observe(0.4, false);
                let mut transcript = slot.transcript.lock().unwrap();
                transcript.start_session(meter.session);
                transcript.begin(meter.session);
                transcript.partial = Some("Synthetic".into());
                let mut translation = slot.translation.lock().unwrap();
                translation.start_session(meter.session, true);
                translation.preview = Some("Synthetic".into());
            }
        }
        let events = capture.reset().unwrap();
        for event in events {
            assert!(event.meter.session > 0);
            assert_eq!(event.meter.phase, Phase::Running);
            assert_eq!(event.transcription.phase, TranscribePhase::Connecting);
            assert_eq!(event.translation.phase, TranslationPhase::Active);
            assert_eq!(event.transcription.session, event.meter.session);
            assert_eq!(event.translation.session, event.meter.session);
            assert!(event.transcription.partial.is_none());
            assert!(event.translation.preview.is_none());
        }
        assert!(
            capture
                .sessions
                .lock()
                .unwrap()
                .slots
                .iter()
                .all(|slot| !slot.cancel.is_cancelled())
        );
    }

    #[test]
    fn shutdown_stops_both_workers_and_waits_for_resource_release() {
        let capture = Capture::default();
        let (ready, signals) = std::sync::mpsc::sync_channel(2);
        {
            let mut sessions = capture.sessions.lock().unwrap();
            for (slot, source) in sessions.slots.iter_mut().zip([Source::Mic, Source::System]) {
                let ready = ready.clone();
                slot.start(
                    source,
                    "test",
                    None,
                    false,
                    capture.notifier.clone(),
                    move |meter, _, _, _| {
                        meter.lock().unwrap().observe(0.25, false);
                        ready.send(()).unwrap();
                        thread::park_timeout(Duration::from_secs(2));
                        if meter.lock().unwrap().phase != Phase::Stopping {
                            return Err("Missing cancellation");
                        }
                        Ok(())
                    },
                )
                .unwrap();
                assert!(
                    slot.start(
                        source,
                        "test",
                        None,
                        false,
                        capture.notifier.clone(),
                        |_, _, _, _| Ok(())
                    )
                    .is_err()
                );
            }
        }
        for _ in 0..2 {
            signals.recv_timeout(Duration::from_secs(2)).unwrap();
        }
        let seen = capture.notifier.version();
        let notifier = capture.notifier.clone();
        let (woke, waiter_done) = std::sync::mpsc::sync_channel(1);
        let waiter = thread::spawn(move || {
            let started = Instant::now();
            notifier.wait_for_change(seen, Duration::from_secs(10));
            woke.send(started.elapsed()).unwrap();
        });
        thread::sleep(Duration::from_millis(30));
        capture.shutdown();
        let elapsed = waiter_done.recv_timeout(Duration::from_secs(1)).unwrap();
        assert!(
            elapsed < Duration::from_millis(450),
            "pending reader slept {elapsed:?}"
        );
        waiter.join().unwrap();
        capture.shutdown();
        let sessions = capture.sessions.lock().unwrap();
        assert!(sessions.closing);
        for slot in &sessions.slots {
            assert!(slot.worker.is_none());
            let status = slot.meter.lock().unwrap();
            assert_eq!(status.phase, Phase::Idle);
            assert_eq!(status.peak, 0.0);
        }
    }

    #[test]
    fn silence_is_not_evidence_of_access_and_stalls_can_recover() {
        let mut m = Meter::default();
        assert!(m.start());
        m.observe(0.0, false);
        assert!(!m.signal_seen);
        m.observe(0.0, true);
        assert_eq!(m.phase, Phase::Stalled);
        m.observe(peak(&[-0.25, 0.0]), false);
        assert_eq!(m.phase, Phase::Running);
        m.observe(0.0, false);
        assert!(m.signal_seen);
        m.stop();
        m.finish(Ok(()));
        assert!(m.start());
        assert!(!m.signal_seen);
    }

    #[test]
    fn repeated_stop_and_restart_reset_only_the_new_session() {
        let mut m = Meter::default();
        m.stop();
        assert_eq!(m.phase, Phase::Idle);
        assert!(m.start());
        assert!(!m.start());
        let session = m.session;
        m.observe(0.5, false);
        let running = m.sequence;
        m.stop();
        assert!(m.sequence > running);
        let stopping = m.sequence;
        m.stop();
        assert_eq!(m.sequence, stopping);
        assert_eq!(m.phase, Phase::Stopping);
        assert!(!m.start());
        m.frames = 30;
        m.finish(Ok(()));
        assert!(m.sequence > stopping);
        assert_eq!(m.frames, 30);
        assert!(m.start());
        assert!(m.session > session);
        assert_eq!(m.sequence, 0);
        assert_eq!(m.frames, 0);
        m.finish(Err("denied"));
        assert_eq!(m.phase, Phase::Failed);
        assert!(m.start());
        assert!(m.error.is_none());
    }

    #[test]
    fn peak_handles_silence_negative_samples_and_clipping() {
        assert_eq!(peak(&[]), 0.0);
        assert_eq!(peak(&[0.0; 64]), 0.0);
        assert_eq!(peak(&[0.25, -0.75]), 0.75);
        assert_eq!(peak(&[1.5]), 1.0);
    }

    #[test]
    fn overflow_drops_whole_stereo_blocks_without_overwriting() {
        let (mut tx, mut rx) = RingBuffer::new(4);
        let dropped = AtomicU64::new(0);
        enqueue(&mut tx, &[0.2, 0.3], 2, &dropped);
        enqueue(&mut tx, &[0.9; 4], 2, &dropped);
        assert_eq!(dropped.load(Relaxed), 2);
        assert_eq!(rx.slots(), 2);
        assert_eq!(rx.pop(), Ok(0.2));
        assert_eq!(rx.pop(), Ok(0.3));
    }

    #[test]
    fn stop_cancels_shared_token_directly_before_late_startup_completes() {
        let mut slot = Slot::default();
        let notifier = Notifier::default();
        let (ready, signals) = std::sync::mpsc::sync_channel(1);
        let (release, gate) = std::sync::mpsc::sync_channel(1);
        slot.start(
            Source::Mic,
            "mic",
            Some(Language::En),
            false,
            notifier,
            move |_, _, cancel, _| {
                ready.send(()).unwrap();
                let _ = gate.recv();
                if !cancel.is_cancelled() {
                    return Err("Stop did not cancel the pending transcription startup.");
                }
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(
            slot.transcript.lock().unwrap().phase,
            TranscribePhase::Connecting
        );
        signals.recv_timeout(Duration::from_secs(1)).unwrap();
        let before = Instant::now();
        slot.stop();
        assert!(before.elapsed() < Duration::from_millis(100));
        {
            let state = slot.transcript.lock().unwrap();
            assert_eq!(state.phase, TranscribePhase::Off);
            assert_eq!(slot.meter.lock().unwrap().phase, Phase::Stopping);
        }
        release.send(()).unwrap();
        slot.worker.take().unwrap().join().unwrap();
        assert_eq!(slot.meter.lock().unwrap().phase, Phase::Idle);
        assert_eq!(slot.transcript.lock().unwrap().phase, TranscribePhase::Off);
    }

    #[test]
    fn meter_only_start_never_enables_transcription() {
        let mut slot = Slot::default();
        let notifier = Notifier::default();
        let (inspect, seen) = std::sync::mpsc::sync_channel(1);
        slot.start(
            Source::System,
            "output",
            None,
            false,
            notifier,
            move |_, transcript, cancel, _| {
                let state = transcript.lock().unwrap();
                inspect
                    .send((
                        state.phase,
                        state.finals.len(),
                        state.partial.is_some(),
                        cancel.is_cancelled(),
                    ))
                    .unwrap();
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(
            seen.recv_timeout(Duration::from_secs(1)).unwrap(),
            (TranscribePhase::Off, 0, false, false)
        );
        slot.worker.take().unwrap().join().unwrap();
        assert_eq!(slot.transcript.lock().unwrap().phase, TranscribePhase::Off);
    }

    #[test]
    fn saved_device_key_is_stable_across_processes() {
        let id = cpal::DeviceId::new(cpal::HostId::CoreAudio, "synthetic-output");
        assert_eq!(device_key(&id), "139e917ca36e0626");
    }

    #[test]
    fn partial_translation_requires_explicit_live_choice() {
        let parse = serde_json::from_str::<TranslationChoice>;
        assert!(matches!(parse("true"), Ok(TranslationChoice::Finals(true))));
        assert!(matches!(
            parse("false"),
            Ok(TranslationChoice::Finals(false))
        ));
        assert!(matches!(parse(r#""live""#), Ok(TranslationChoice::Live)));
        assert!(parse(r#""other""#).is_err());
        assert!(validate_opt_ins(Source::Mic, true, TranslationChoice::Live).is_err());
        assert!(validate_opt_ins(Source::System, true, TranslationChoice::Live).is_ok());
        assert!(validate_opt_ins(Source::System, false, TranslationChoice::Live).is_err());
    }

    #[test]
    fn translation_requires_transcription_and_stops_with_the_source() {
        let validate = |stt, translate| {
            validate_opt_ins(Source::Mic, stt, TranslationChoice::Finals(translate))
        };
        assert!(validate(false, true).is_err());
        assert!(validate(false, false).is_ok());
        assert!(validate(true, false).is_ok());
        assert!(validate(true, true).is_ok());
        let mut slot = Slot::default();
        let notifier = Notifier::default();
        let (ready_tx, ready_rx) = std::sync::mpsc::sync_channel(1);
        let (release_tx, release_rx) = std::sync::mpsc::sync_channel(1);
        slot.start(
            Source::Mic,
            "mic",
            Some(Language::Es),
            true,
            notifier,
            move |_, _, _, _| {
                let _ = ready_tx.send(());
                let _ = release_rx.recv_timeout(Duration::from_secs(5));
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(slot.transcript.lock().unwrap().language, Language::Es);
        assert_eq!(
            slot.translation.lock().unwrap().phase,
            TranslationPhase::Active
        );
        ready_rx.recv_timeout(Duration::from_secs(1)).unwrap();
        slot.stop();
        assert_eq!(
            slot.translation.lock().unwrap().phase,
            TranslationPhase::Off
        );
        let _ = release_tx.send(());
        slot.worker.take().unwrap().join().unwrap();
        assert_eq!(
            slot.translation.lock().unwrap().phase,
            TranslationPhase::Off
        );
        let mut meter_only = Slot::default();
        let notifier = Notifier::default();
        meter_only
            .start(
                Source::Mic,
                "mic",
                None,
                true,
                notifier,
                |_, _, _, _| Ok(()),
            )
            .unwrap();
        assert_eq!(
            meter_only.translation.lock().unwrap().phase,
            TranslationPhase::Off
        );
        meter_only.worker.take().unwrap().join().unwrap();
    }

    #[test]
    fn enabled_worker_start_failure_is_visible_in_transcript() {
        let mut slot = Slot::default();
        let notifier = Notifier::default();
        slot.start(
            Source::Mic,
            "mic",
            Some(Language::En),
            false,
            notifier,
            |_, _, _, _| Err("lost"),
        )
        .unwrap();
        assert_eq!(
            slot.transcript.lock().unwrap().phase,
            TranscribePhase::Connecting
        );
        slot.worker.take().unwrap().join().unwrap();
        let state = slot.transcript.lock().unwrap();
        assert_eq!(state.phase, TranscribePhase::Failed);
        assert_eq!(state.error, Some("Transcription stopped unexpectedly."));
    }

    #[test]
    fn pending_start_rejects_overlap_and_stop_or_shutdown_cancels_it() {
        let capture = Capture::default();
        let token = capture.reserve_start(Source::Mic).unwrap();
        assert_eq!(capture.reserve_start(Source::Mic), Err(START_PENDING));
        let system_token = capture.reserve_start(Source::System).unwrap();
        assert_ne!(token, system_token);
        capture.stop_source(Source::System).unwrap();
        {
            let sessions = capture.sessions.lock().unwrap();
            assert_eq!(sessions.slots[0].pending_start, Some(token));
            assert_eq!(sessions.slots[1].pending_start, None);
        }
        capture.stop_source(Source::Mic).unwrap();
        let mut key = Some("synthetic-key".to_owned());
        let mut openai_key = Some("synthetic-openai-key".to_owned());
        let step = capture
            .start_reserved(
                Source::Mic,
                "0123456789abcdef",
                true,
                TranslationChoice::Finals(true),
                Language::En,
                token,
                &mut key,
                &mut openai_key,
            )
            .unwrap();
        assert!(matches!(step, StartStep::Cancelled));
        assert_eq!(key.as_deref(), Some("synthetic-key"));
        assert_eq!(openai_key.as_deref(), Some("synthetic-openai-key"));
        {
            let sessions = capture.sessions.lock().unwrap();
            let slot = &sessions.slots[0];
            assert!(slot.worker.is_none());
            assert_eq!(slot.meter.lock().unwrap().phase, Phase::Idle);
        }

        let next = capture.reserve_start(Source::Mic).unwrap();
        assert_ne!(next, token);
        assert!(matches!(
            capture
                .start_reserved(
                    Source::Mic,
                    "0123456789abcdef",
                    true,
                    TranslationChoice::Finals(true),
                    Language::En,
                    token,
                    &mut key,
                    &mut openai_key,
                )
                .unwrap(),
            StartStep::Cancelled
        ));
        assert_eq!(
            capture.sessions.lock().unwrap().slots[0].pending_start,
            Some(next),
            "a stale start must not clear a newer reservation"
        );
        capture.shutdown();
        {
            let sessions = capture.sessions.lock().unwrap();
            assert!(sessions.closing);
            assert_eq!(sessions.slots[0].pending_start, None);
            assert_eq!(sessions.slots[1].pending_start, None);
        }
        assert_eq!(capture.reserve_start(Source::Mic), Err("Window closing"));
    }

    #[test]
    fn join_worker_step_keeps_reservation_until_cancelled_or_joined() {
        let capture = Capture::default();
        {
            let mut sessions = capture.sessions.lock().unwrap();
            sessions.slots[0]
                .start(
                    Source::Mic,
                    "mic",
                    None,
                    false,
                    capture.notifier.clone(),
                    |_, _, _, _| Ok(()),
                )
                .unwrap();
        }
        let deadline = Instant::now() + Duration::from_secs(2);
        loop {
            let phase = capture.sessions.lock().unwrap().slots[0]
                .meter
                .lock()
                .unwrap()
                .phase;
            if phase == Phase::Idle {
                break;
            }
            assert!(Instant::now() < deadline, "worker did not finish");
            thread::sleep(Duration::from_millis(5));
        }
        let token = capture.reserve_start(Source::Mic).unwrap();
        let mut key = None;
        let mut openai_key = None;
        let step = capture
            .start_reserved(
                Source::Mic,
                "0123456789abcdef",
                false,
                TranslationChoice::Finals(false),
                Language::En,
                token,
                &mut key,
                &mut openai_key,
            )
            .unwrap();
        let worker = match step {
            StartStep::JoinWorker(worker) => worker,
            StartStep::Started | StartStep::Cancelled => panic!("expected finished worker"),
        };
        assert_eq!(
            capture.sessions.lock().unwrap().slots[0].pending_start,
            Some(token)
        );
        capture.stop_source(Source::Mic).unwrap();
        let _ = worker.join();
        assert!(matches!(
            capture
                .start_reserved(
                    Source::Mic,
                    "0123456789abcdef",
                    false,
                    TranslationChoice::Finals(false),
                    Language::En,
                    token,
                    &mut key,
                    &mut openai_key,
                )
                .unwrap(),
            StartStep::Cancelled
        ));
        assert!(capture.sessions.lock().unwrap().slots[0].worker.is_none());

        let token = capture.reserve_start(Source::Mic).unwrap();
        assert_eq!(
            capture.handle_join_result(Source::Mic, token, false),
            Err(JOIN_FAILED)
        );
        assert_eq!(
            capture.sessions.lock().unwrap().slots[0].pending_start,
            None
        );
        assert_eq!(
            capture.reserve_start(Source::Mic),
            Ok(token.wrapping_add(1))
        );
    }

    #[test]
    fn join_success_keeps_reservation_and_stale_join_failure_does_not_clear_newer_one() {
        let capture = Capture::default();
        let token = capture.reserve_start(Source::Mic).unwrap();
        assert_eq!(capture.handle_join_result(Source::Mic, token, true), Ok(()));
        assert_eq!(
            capture.sessions.lock().unwrap().slots[0].pending_start,
            Some(token)
        );
        capture.stop_source(Source::Mic).unwrap();
        let newer = capture.reserve_start(Source::Mic).unwrap();
        assert_eq!(
            capture.handle_join_result(Source::Mic, token, false),
            Err(JOIN_FAILED)
        );
        assert_eq!(
            capture.sessions.lock().unwrap().slots[0].pending_start,
            Some(newer)
        );
    }
}
