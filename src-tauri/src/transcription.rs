use crate::audio::Notifier;
use crate::translation::{STT_UNAVAILABLE, TranslationSink};
use futures_util::{SinkExt, StreamExt};
use serde::Serialize;
use std::{
    collections::{HashSet, VecDeque},
    sync::{Arc, Mutex},
    thread::{self, JoinHandle},
    time::Duration,
};
use tokio::sync::{mpsc, watch};
use tokio::time::{Instant, MissedTickBehavior, interval_at};
use tokio_tungstenite::{
    connect_async_with_config,
    tungstenite::{
        self as ws,
        client::IntoClientRequest,
        http::HeaderValue,
        protocol::{Message, WebSocketConfig},
    },
};

const ENDPOINT: &str = "wss://api.deepgram.com/v1/listen";
pub(crate) const KEY_REJECTED: &str =
    "Deepgram rejected the API key. Check the saved key or DEEPGRAM_API_KEY.";
const MAX_RECONNECTS: u8 = 3;
const MAX_FINALS: usize = 100;
const MAX_DEDUPE_KEYS: usize = 512;
const MAX_TEXT_CHARS: usize = 4096;
const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;
const AUDIO_QUEUE_CHUNKS: usize = 8;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const SEND_TIMEOUT: Duration = Duration::from_secs(2);
const RETRY_BASE: Duration = Duration::from_millis(300);
const PING_INTERVAL: Duration = Duration::from_secs(1);
const WATCHDOG: Duration = Duration::from_secs(3);
const KEEPALIVE_AFTER: Duration = Duration::from_secs(4);
const KEEPALIVE: &str = r#"{"type":"KeepAlive"}"#;
const LOST_AFTER_RETRIES: &str = "Transcription connection lost after retries. Stop and restart.";
const PROVIDER_ERROR: &str = "Deepgram reported a streaming error.";

#[derive(Clone, Copy, PartialEq, Eq, Debug, Default, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum TranscribePhase {
    #[default]
    Off,
    Connecting,
    Listening,
    Reconnecting,
    Failed,
}

#[derive(Clone, Copy, Debug, Default, serde::Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Language {
    #[default]
    En,
    Es,
}

#[derive(Clone, Debug, Serialize)]
pub(crate) struct FinalSegment {
    pub(crate) connection: u8,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) speaker: Option<u16>,
    pub(crate) captured_at: u64,
    pub(crate) id: u64,
    pub(crate) text: String,
    pub(crate) start_ms: u64,
    pub(crate) duration_ms: u64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub(crate) struct TranscriptMetrics {
    pub(crate) audio_ms: u64,
    pub(crate) final_count: u64,
    pub(crate) final_lag_ms_total: u64,
}

#[derive(Clone, Debug, Default, Serialize)]
pub(crate) struct Transcript {
    #[serde(skip)]
    pub(crate) diarize: bool,
    #[serde(skip)]
    sent_ms: u64,
    #[serde(skip)]
    cleared_ms: u64,
    #[serde(skip)]
    conversation: u64,
    pub(crate) language: Language,
    pub(crate) session: u64,
    pub(crate) sequence: u64,
    pub(crate) phase: TranscribePhase,
    pub(crate) partial: Option<String>,
    pub(crate) finals: Vec<FinalSegment>,
    pub(crate) error: Option<&'static str>,
    pub(crate) reconnects: u8,
    pub(crate) dropped_frames: u64,
    pub(crate) latency_ms: Option<u64>,
    pub(crate) metrics: TranscriptMetrics,
    #[serde(skip)]
    closed: bool,
}

#[derive(Default)]
struct Dedupe {
    seen: HashSet<(u64, u64)>,
    order: VecDeque<(u64, u64)>,
}

impl Dedupe {
    fn insert(&mut self, key: (u64, u64)) -> bool {
        if !self.seen.insert(key) {
            return false;
        }
        self.order.push_back(key);
        if self.order.len() > MAX_DEDUPE_KEYS
            && let Some(old) = self.order.pop_front()
        {
            self.seen.remove(&old);
        }
        true
    }
}

#[derive(Debug, Clone, PartialEq)]
struct ParsedResult {
    turns: Vec<Turn>,
    is_final: bool,
    start_ms: u64,
    duration_ms: u64,
    last_word_end_ms: Option<u64>,
    text: String,
}

#[derive(Debug, Clone, PartialEq)]
struct Turn {
    speaker: u16,
    text: String,
    start_ms: u64,
    end_ms: u64,
}

#[derive(Debug, Clone, PartialEq)]
enum ProviderMessage {
    Result(ParsedResult),
    Error,
    Ignored,
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum Frame {
    Text(String),
    Activity,
    Closed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ConnectFailure {
    Auth,
    Credits,
    RateLimit,
    Config,
    Redirect,
    Network,
}

impl ConnectFailure {
    fn retryable(self) -> bool {
        matches!(self, Self::Network)
    }

    fn message(self) -> &'static str {
        match self {
            Self::Auth => KEY_REJECTED,
            Self::Credits => {
                "Deepgram reported insufficient credits. Check your Deepgram plan and billing."
            }
            Self::RateLimit => "Deepgram rate limit reached. Retry later.",
            Self::Config => "Deepgram rejected the streaming configuration.",
            Self::Redirect => "Deepgram redirected the connection. Redirects are not allowed.",
            Self::Network => LOST_AFTER_RETRIES,
        }
    }
}

struct ListenRequest {
    url: String,
    key: String,
}

#[allow(async_fn_in_trait)]
trait ListenReader {
    async fn next(&mut self) -> Frame;
}

#[allow(async_fn_in_trait)]
trait ListenWriter {
    async fn send_audio(&mut self, bytes: &[u8]) -> Result<(), ()>;
    async fn send_control(&mut self, text: &'static str) -> Result<(), ()>;
    async fn send_ping(&mut self) -> Result<(), ()>;
}

#[allow(async_fn_in_trait)]
trait ListenProvider {
    type Reader: ListenReader;
    type Writer: ListenWriter;

    async fn connect(
        &self,
        request: &ListenRequest,
    ) -> Result<(Self::Reader, Self::Writer), ConnectFailure>;
}

struct Deepgram;

struct DeepgramReader {
    stream: futures_util::stream::SplitStream<
        tokio_tungstenite::WebSocketStream<
            tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
        >,
    >,
}

struct DeepgramWriter {
    sink: futures_util::stream::SplitSink<
        tokio_tungstenite::WebSocketStream<
            tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
        >,
        Message,
    >,
}

impl ListenReader for DeepgramReader {
    async fn next(&mut self) -> Frame {
        match self.stream.next().await {
            Some(Ok(Message::Text(text))) => Frame::Text(text.to_string()),
            Some(Ok(Message::Binary(_)))
            | Some(Ok(Message::Ping(_)))
            | Some(Ok(Message::Pong(_)))
            | Some(Ok(Message::Frame(_))) => Frame::Activity,
            Some(Ok(Message::Close(_))) | Some(Err(_)) | None => Frame::Closed,
        }
    }
}

impl ListenWriter for DeepgramWriter {
    async fn send_audio(&mut self, bytes: &[u8]) -> Result<(), ()> {
        self.sink
            .send(Message::binary(bytes.to_vec()))
            .await
            .map_err(|_| ())
    }

    async fn send_control(&mut self, text: &'static str) -> Result<(), ()> {
        self.sink.send(Message::text(text)).await.map_err(|_| ())
    }

    async fn send_ping(&mut self) -> Result<(), ()> {
        self.sink
            .send(Message::Ping(Vec::new().into()))
            .await
            .map_err(|_| ())
    }
}

fn authorization_header(key: &str) -> Result<HeaderValue, ConnectFailure> {
    let mut value =
        HeaderValue::from_str(&format!("Token {key}")).map_err(|_| ConnectFailure::Auth)?;
    value.set_sensitive(true);
    Ok(value)
}

fn connect_failure(error: ws::Error) -> ConnectFailure {
    match error {
        ws::Error::Http(response) => match response.status().as_u16() {
            401 | 403 => ConnectFailure::Auth,
            402 => ConnectFailure::Credits,
            400 | 404 => ConnectFailure::Config,
            429 => ConnectFailure::RateLimit,
            300..=399 => ConnectFailure::Redirect,
            _ => ConnectFailure::Network,
        },
        _ => ConnectFailure::Network,
    }
}

impl ListenProvider for Deepgram {
    type Reader = DeepgramReader;
    type Writer = DeepgramWriter;

    async fn connect(
        &self,
        request: &ListenRequest,
    ) -> Result<(Self::Reader, Self::Writer), ConnectFailure> {
        #[allow(deprecated)] // ring is the single pinned provider feature for rustls.
        let _ = rustls::crypto::ring::default_provider().install_default();
        let mut http = request
            .url
            .as_str()
            .into_client_request()
            .map_err(|_| ConnectFailure::Config)?;
        http.headers_mut()
            .insert("Authorization", authorization_header(&request.key)?);
        let config = WebSocketConfig::default()
            .max_message_size(Some(1 << 20))
            .max_frame_size(Some(1 << 20));
        let (socket, _) = connect_async_with_config(http, Some(config), true)
            .await
            .map_err(connect_failure)?;
        let (sink, stream) = socket.split();
        Ok((DeepgramReader { stream }, DeepgramWriter { sink }))
    }
}

#[derive(Clone, Copy, Debug)]
struct RetryPolicy {
    max_reconnects: u8,
    connect_timeout: Duration,
    send_timeout: Duration,
    retry_base: Duration,
    ping_interval: Duration,
    watchdog: Duration,
    keepalive_after: Duration,
}

impl Default for RetryPolicy {
    fn default() -> Self {
        Self {
            max_reconnects: MAX_RECONNECTS,
            connect_timeout: CONNECT_TIMEOUT,
            send_timeout: SEND_TIMEOUT,
            retry_base: RETRY_BASE,
            ping_interval: PING_INTERVAL,
            watchdog: WATCHDOG,
            keepalive_after: KEEPALIVE_AFTER,
        }
    }
}

struct AudioChunk {
    conversation: u64,
    bytes: Vec<u8>,
    frames: u32,
}

#[derive(Clone)]
pub(crate) struct Cancel {
    stopped: Arc<Mutex<bool>>,
    wake: watch::Sender<bool>,
}

impl Default for Cancel {
    fn default() -> Self {
        let (wake, _) = watch::channel(false);
        Self {
            stopped: Arc::new(Mutex::new(false)),
            wake,
        }
    }
}

impl Cancel {
    pub(crate) fn cancel(&self) {
        {
            let mut stopped = self.stopped.lock().unwrap_or_else(|e| e.into_inner());
            *stopped = true;
        }
        let _ = self.wake.send_replace(true);
    }

    pub(crate) fn is_cancelled(&self) -> bool {
        *self.stopped.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub(crate) fn subscribe(&self) -> watch::Receiver<bool> {
        self.wake.subscribe()
    }

    // Stop takes the same short lock before returning, so no enqueue can start after it.
    pub(crate) fn run_if_active(&self, run: impl FnOnce()) -> bool {
        let stopped = self.stopped.lock().unwrap_or_else(|e| e.into_inner());
        if *stopped {
            return false;
        }
        run();
        true
    }
}

pub(crate) struct Session {
    audio: mpsc::Sender<AudioChunk>,
    cancel: Cancel,
    thread: Option<JoinHandle<()>>,
    transcript: Arc<Mutex<Transcript>>,
    notifier: Notifier,
    session: u64,
}

impl Session {
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn start_with_key(
        session: u64,
        sample_rate: u32,
        transcript: Arc<Mutex<Transcript>>,
        notifier: Notifier,
        cancel: Cancel,
        key: Result<String, &'static str>,
        translation: Option<TranslationSink>,
    ) -> Option<Self> {
        if cancel.is_cancelled() {
            return None;
        }
        let translation_control = translation.as_ref().map(TranslationSink::control);
        let key = match key {
            Ok(key) => key,
            Err(message) => {
                if let Some(control) = &translation_control {
                    control.terminate(STT_UNAVAILABLE);
                }
                mutate(
                    &transcript,
                    session,
                    |t| t.fail(session, message),
                    &notifier,
                );
                return None;
            }
        };
        let url = {
            let state = transcript.lock().unwrap_or_else(|e| e.into_inner());
            let mut url = listen_url(sample_rate, state.language);
            if state.diarize {
                url.push_str("&diarize_model=latest");
            }
            url
        };
        let request = ListenRequest { url, key };
        let (audio, audio_rx) = mpsc::channel(AUDIO_QUEUE_CHUNKS);
        let worker_state = Arc::clone(&transcript);
        let worker_notifier = notifier.clone();
        let worker_cancel = cancel.clone();
        let fallback_state = Arc::clone(&transcript);
        let fallback_notifier = notifier.clone();
        let worker_translation_control = translation_control.clone();
        let spawn = thread::Builder::new()
            .name("deepgram-stt".into())
            .spawn(move || {
                let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    let Ok(runtime) = tokio::runtime::Builder::new_current_thread()
                        .enable_all()
                        .build()
                    else {
                        if let Some(control) = &worker_translation_control {
                            control.terminate(STT_UNAVAILABLE);
                        }
                        mutate(
                            &worker_state,
                            session,
                            |t| t.fail(session, "Could not start transcription worker."),
                            &worker_notifier,
                        );
                        return;
                    };
                    runtime.block_on(run_session(
                        Deepgram,
                        request,
                        audio_rx,
                        worker_cancel,
                        worker_state,
                        worker_notifier,
                        session,
                        sample_rate,
                        RetryPolicy::default(),
                        translation,
                    ));
                }));
                if outcome.is_err() {
                    if let Some(control) = &worker_translation_control {
                        control.terminate(STT_UNAVAILABLE);
                    }
                    mutate(
                        &fallback_state,
                        session,
                        |t| t.fail(session, "Transcription worker stopped unexpectedly."),
                        &fallback_notifier,
                    );
                }
            });
        match spawn {
            Ok(thread) => Some(Self {
                audio,
                cancel,
                thread: Some(thread),
                transcript,
                notifier,
                session,
            }),
            Err(_) => {
                if let Some(control) = &translation_control {
                    control.terminate(STT_UNAVAILABLE);
                }
                mutate(
                    &transcript,
                    session,
                    |t| t.fail(session, "Could not start transcription worker."),
                    &notifier,
                );
                None
            }
        }
    }

    pub(crate) fn conversation(&self) -> u64 {
        self.transcript
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .conversation
    }

    pub(crate) fn push_samples(&self, data: &[f32], channels: usize, conversation: u64) {
        if self.cancel.is_cancelled() {
            return;
        }
        let (bytes, frames) = linear16_mono(data, channels);
        if frames == 0 {
            return;
        }
        let chunk = AudioChunk {
            conversation,
            bytes,
            frames: frames as u32,
        };
        self.cancel
            .run_if_active(|| match self.audio.try_send(chunk) {
                Ok(()) => {}
                Err(mpsc::error::TrySendError::Full(_)) => {
                    mutate(
                        &self.transcript,
                        self.session,
                        |t| t.add_dropped(self.session, frames as u64),
                        &self.notifier,
                    );
                }
                // The receiver has already ended; late capture samples are discarded.
                Err(mpsc::error::TrySendError::Closed(_)) => {}
            });
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        self.cancel.cancel();
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

fn linear16_mono(data: &[f32], channels: usize) -> (Vec<u8>, usize) {
    if channels == 0 {
        return (Vec::new(), 0);
    }
    let frames = data.len() / channels;
    let mut bytes = Vec::with_capacity(frames * 2);
    for frame in data.chunks_exact(channels) {
        let mono = frame.iter().copied().sum::<f32>() / channels as f32;
        let sample = (mono.clamp(-1.0, 1.0) * f32::from(i16::MAX)).round() as i16;
        bytes.extend_from_slice(&sample.to_le_bytes());
    }
    (bytes, frames)
}

fn listen_url(sample_rate: u32, language: Language) -> String {
    let code = match language {
        Language::En => "en",
        Language::Es => "es",
    };
    format!(
        "{ENDPOINT}?model=nova-3&language={code}&encoding=linear16&sample_rate={sample_rate}&channels=1&interim_results=true&smart_format=true&mip_opt_out=true"
    )
}

fn clamp_text(text: &str) -> String {
    text.trim().chars().take(MAX_TEXT_CHARS).collect()
}

fn parse_millis(value: Option<&serde_json::Value>) -> Option<u64> {
    let seconds = value?.as_f64()?;
    if !seconds.is_finite() || seconds < 0.0 {
        return None;
    }
    let millis = (seconds * 1000.0).round();
    if !millis.is_finite() || millis < 0.0 || millis > MAX_SAFE_INTEGER as f64 {
        return None;
    }
    Some(millis as u64)
}

// Reject incomplete attribution as a unit so no words disappear or shift speakers.
fn speaker_turns(alternative: &serde_json::Value) -> Option<Vec<Turn>> {
    let mut turns: Vec<Turn> = Vec::new();
    let mut remaining = MAX_TEXT_CHARS;
    for word in alternative.get("words")?.as_array()? {
        let speaker = u16::try_from(word.get("speaker")?.as_u64()?).ok()?;
        let start_ms = parse_millis(word.get("start"))?;
        let end_ms = parse_millis(word.get("end"))?;
        let text = word
            .get("punctuated_word")
            .or_else(|| word.get("word"))?
            .as_str()?
            .trim();
        if text.is_empty()
            || end_ms < start_ms
            || turns.last().is_some_and(|last| start_ms < last.start_ms)
        {
            return None;
        }
        remaining = remaining.checked_sub(text.chars().count())?;
        if let Some(last) = turns.last_mut().filter(|last| last.speaker == speaker) {
            remaining = remaining.checked_sub(1)?;
            last.text.push(' ');
            last.text.push_str(text);
            last.end_ms = end_ms;
        } else {
            if turns.len() >= MAX_FINALS {
                return None;
            }
            turns.push(Turn {
                speaker,
                start_ms,
                end_ms,
                text: text.to_owned(),
            });
        }
    }
    Some(turns)
}

fn last_word_end_ms(alternative: &serde_json::Value, segment_start_ms: u64) -> Option<u64> {
    let word = alternative.get("words")?.as_array()?.last()?;
    let end_ms = parse_millis(word.get("end"))?;
    if end_ms < segment_start_ms
        || parse_millis(word.get("start")).is_some_and(|start_ms| end_ms < start_ms)
    {
        return None;
    }
    Some(end_ms)
}

fn parse_result(value: &serde_json::Value) -> Option<ParsedResult> {
    let is_final = value
        .get("is_final")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false);
    let start_ms = parse_millis(value.get("start"))?;
    let duration_ms = parse_millis(value.get("duration"))?;
    let alternative = value
        .get("channel")?
        .get("alternatives")?
        .as_array()?
        .first()?;
    let transcript = alternative.get("transcript")?.as_str()?;
    Some(ParsedResult {
        turns: if is_final {
            speaker_turns(alternative).unwrap_or_default()
        } else {
            Vec::new()
        },
        is_final,
        start_ms,
        duration_ms,
        last_word_end_ms: last_word_end_ms(alternative, start_ms),
        text: clamp_text(transcript),
    })
}

#[cfg(test)]
fn parse_message(raw: &str) -> ProviderMessage {
    parse_after(raw, 0)
}

fn parse_after(raw: &str, cleared_ms: u64) -> ProviderMessage {
    let Ok(mut value) = serde_json::from_str::<serde_json::Value>(raw) else {
        return ProviderMessage::Ignored;
    };
    // A final may straddle the clear action; keep only words spoken after the boundary.
    if value["type"] == "Results"
        && parse_millis(value.get("start")).is_some_and(|start| start < cleared_ms)
    {
        let Some(alt) = value
            .get_mut("channel")
            .and_then(|c| c.get_mut("alternatives"))
            .and_then(|a| a.get_mut(0))
        else {
            return ProviderMessage::Ignored;
        };
        let Some(words) = alt.get_mut("words").and_then(|w| w.as_array_mut()) else {
            return ProviderMessage::Ignored;
        };
        words.retain(|w| parse_millis(w.get("start")).is_some_and(|start| start >= cleared_ms));
        if words.is_empty() {
            return ProviderMessage::Ignored;
        }
        let text = words
            .iter()
            .filter_map(|w| w.get("punctuated_word").or_else(|| w.get("word"))?.as_str())
            .collect::<Vec<_>>()
            .join(" ");
        alt["transcript"] = text.into();
    }
    match value.get("type").and_then(serde_json::Value::as_str) {
        Some("Results") => parse_result(&value)
            .map(ProviderMessage::Result)
            .unwrap_or(ProviderMessage::Ignored),
        Some("Error") => ProviderMessage::Error,
        _ => ProviderMessage::Ignored,
    }
}

impl Transcript {
    pub(crate) fn clear_conversation(&mut self) {
        self.conversation = self.conversation.wrapping_add(1);
        self.cleared_ms = self.sent_ms;
        self.finals.clear();
        self.partial = None;
        self.latency_ms = None;
        self.metrics = TranscriptMetrics::default();
        self.touch();
    }

    pub(crate) fn start_session(&mut self, session: u64) {
        let metrics = self.metrics;
        *self = Self {
            session,
            metrics,
            ..Self::default()
        };
    }

    fn record_sent(&mut self, sent_ms: u64, conversation: u64) {
        self.metrics.audio_ms = self
            .metrics
            .audio_ms
            .saturating_add(sent_ms.saturating_sub(self.sent_ms));
        self.sent_ms = sent_ms;
        // An old chunk already in flight still advances the provider's clock.
        if conversation != self.conversation {
            self.cleared_ms = sent_ms;
        }
    }

    pub(crate) fn stop(&mut self, session: u64) -> bool {
        if self.session != session {
            return false;
        }
        self.closed = true;
        if self.phase == TranscribePhase::Off {
            return false;
        }
        self.phase = TranscribePhase::Off;
        self.partial = None;
        self.error = None;
        self.touch();
        true
    }

    fn touch(&mut self) {
        self.sequence = self.sequence.wrapping_add(1);
    }

    fn active(&self, session: u64) -> bool {
        self.session == session
            && !matches!(self.phase, TranscribePhase::Off | TranscribePhase::Failed)
    }

    pub(crate) fn begin(&mut self, session: u64) -> bool {
        if self.session != session || self.phase != TranscribePhase::Off || self.closed {
            return false;
        }
        self.phase = TranscribePhase::Connecting;
        self.touch();
        true
    }

    fn ready(&self, session: u64) -> bool {
        self.session == session && self.phase == TranscribePhase::Connecting && !self.closed
    }

    fn listening(&mut self, session: u64) -> bool {
        if !self.active(session) {
            return false;
        }
        let changed = self.phase != TranscribePhase::Listening
            || self.partial.is_some()
            || self.error.is_some()
            || self.latency_ms.is_some();
        if changed {
            self.phase = TranscribePhase::Listening;
            self.sent_ms = 0;
            self.cleared_ms = 0;
            self.partial = None;
            self.error = None;
            self.latency_ms = None;
            self.touch();
        }
        changed
    }

    fn reconnecting(&mut self, session: u64, attempt: u8) -> bool {
        if !self.active(session) {
            return false;
        }
        self.phase = TranscribePhase::Reconnecting;
        self.reconnects = attempt;
        self.partial = None;
        self.error = None;
        self.latency_ms = None;
        self.touch();
        true
    }

    pub(crate) fn fail(&mut self, session: u64, message: &'static str) -> bool {
        if self.session != session || self.closed || self.phase == TranscribePhase::Off {
            return false;
        }
        if self.phase == TranscribePhase::Failed && self.error == Some(message) {
            return false;
        }
        self.phase = TranscribePhase::Failed;
        self.partial = None;
        self.error = Some(message);
        self.touch();
        true
    }

    fn provider_error(&mut self, session: u64) -> bool {
        if !self.active(session) || self.error == Some(PROVIDER_ERROR) {
            return false;
        }
        self.error = Some(PROVIDER_ERROR);
        self.touch();
        true
    }

    fn add_dropped(&mut self, session: u64, frames: u64) -> bool {
        if !self.active(session) || frames == 0 {
            return false;
        }
        self.dropped_frames = self.dropped_frames.saturating_add(frames);
        self.touch();
        true
    }

    fn apply_result(
        &mut self,
        session: u64,
        result: ParsedResult,
        sent_ms: u64,
        dedupe: &mut Dedupe,
    ) -> bool {
        if self.session != session || self.phase != TranscribePhase::Listening {
            return false;
        }
        if result.is_final {
            if result.text.is_empty() {
                let mut changed = false;
                if self.partial.is_some() {
                    self.partial = None;
                    changed = true;
                }
                if self.error.is_some() {
                    self.error = None;
                    changed = true;
                }
                if changed {
                    self.touch();
                }
                return changed;
            }
            // Segment identity is provider timing within this connection, never its text.
            if !dedupe.insert((result.start_ms, result.duration_ms)) {
                return false;
            }
            if let Some(end_ms) = result.last_word_end_ms
                && let Some(lag_ms) = sent_ms.checked_sub(end_ms)
            {
                self.metrics.final_count = self.metrics.final_count.saturating_add(1);
                self.metrics.final_lag_ms_total =
                    self.metrics.final_lag_ms_total.saturating_add(lag_ms);
            }
            self.partial = None;
            self.error = None;
            let captured_at = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as u64;
            let turns = if self.diarize {
                result.turns
            } else {
                Vec::new()
            };
            let mut append = |speaker, text, start_ms, duration_ms| {
                if self.finals.len() >= MAX_FINALS {
                    self.finals.remove(0);
                }
                self.touch();
                self.finals.push(FinalSegment {
                    connection: self.reconnects,
                    captured_at,
                    id: self.sequence,
                    speaker,
                    text,
                    start_ms,
                    duration_ms,
                });
            };
            if turns.len() <= 1 {
                append(
                    turns.first().map(|t| t.speaker),
                    result.text,
                    result.start_ms,
                    result.duration_ms,
                );
            } else {
                for turn in turns {
                    append(
                        Some(turn.speaker),
                        turn.text,
                        turn.start_ms,
                        turn.end_ms - turn.start_ms,
                    );
                }
            }
            true
        } else {
            let end_ms = result.start_ms.saturating_add(result.duration_ms);
            let latency_ms = sent_ms.saturating_sub(end_ms);
            let partial = if result.text.is_empty() {
                None
            } else {
                Some(result.text)
            };
            let changed = self.partial != partial
                || self.latency_ms != Some(latency_ms)
                || self.error.is_some();
            if changed {
                self.partial = partial;
                self.latency_ms = Some(latency_ms);
                self.error = None;
                self.touch();
            }
            changed
        }
    }
}

fn mutate(
    transcript: &Mutex<Transcript>,
    _session: u64,
    change: impl FnOnce(&mut Transcript) -> bool,
    notifier: &Notifier,
) -> bool {
    let changed = {
        let mut state = transcript.lock().unwrap_or_else(|e| e.into_inner());
        change(&mut state)
    };
    if changed {
        notifier.signal();
    }
    changed
}

fn retry_delay(policy: &RetryPolicy, attempt: u8) -> Duration {
    let shift = attempt.saturating_sub(1).min(4);
    policy.retry_base.saturating_mul(1 << shift)
}

pub(crate) async fn wait_cancelled(cancel: &mut watch::Receiver<bool>) {
    loop {
        if *cancel.borrow_and_update() {
            return;
        }
        if cancel.changed().await.is_err() {
            return;
        }
    }
}

async fn wait_or_cancel(duration: Duration, cancel: &mut watch::Receiver<bool>) -> bool {
    tokio::select! {
        biased;
        _ = wait_cancelled(cancel) => false,
        _ = tokio::time::sleep(duration) => true,
    }
}

fn discard_queued(
    audio: &mut mpsc::Receiver<AudioChunk>,
    transcript: &Mutex<Transcript>,
    session: u64,
    notifier: &Notifier,
) {
    let mut frames = 0u64;
    while let Ok(chunk) = audio.try_recv() {
        frames = frames.saturating_add(u64::from(chunk.frames));
    }
    if frames > 0 {
        mutate(
            transcript,
            session,
            |t| t.add_dropped(session, frames),
            notifier,
        );
    }
}

#[allow(clippy::too_many_arguments)]
fn handle_provider_text(
    raw: &str,
    session: u64,
    dedupe: &mut Dedupe,
    sent_samples: u64,
    sample_rate: u32,
    transcript: &Mutex<Transcript>,
    notifier: &Notifier,
    translation: Option<&TranslationSink>,
) {
    let boundary = transcript
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .cleared_ms;
    let message = parse_after(raw, boundary);
    if matches!(message, ProviderMessage::Ignored) {
        return;
    }
    let candidate_final = matches!(
        &message,
        ProviderMessage::Result(result) if result.is_final && !result.text.is_empty()
    );
    let sent_ms = sent_samples.saturating_mul(1000) / u64::from(sample_rate.max(1));
    let mut finalized = Vec::new();
    let changed = {
        let mut state = transcript.lock().unwrap_or_else(|e| e.into_inner());
        if state.cleared_ms != boundary {
            return;
        }
        let previous = state.sequence;
        let changed = match message {
            ProviderMessage::Result(result) => state.apply_result(session, result, sent_ms, dedupe),
            ProviderMessage::Error => state.provider_error(session),
            ProviderMessage::Ignored => false,
        };
        if changed
            && !candidate_final
            && let Some(sink) = translation
        {
            sink.partial(state.partial.as_deref());
        }
        if changed && candidate_final && translation.is_some() {
            for segment in state.finals.iter().filter(|segment| segment.id > previous) {
                finalized.push((segment.id, segment.text.clone()));
            }
        }
        changed
    };
    if let Some(sink) = translation {
        for (segment_id, text) in finalized {
            sink.enqueue(segment_id, text);
        }
    }
    if changed {
        notifier.signal();
    }
}

fn fail_terminal(
    transcript: &Mutex<Transcript>,
    session: u64,
    message: &'static str,
    notifier: &Notifier,
    translation: Option<&TranslationSink>,
) {
    mutate(transcript, session, |t| t.fail(session, message), notifier);
    if let Some(sink) = translation {
        sink.terminate(STT_UNAVAILABLE);
    }
}

enum RetryWait {
    Go,
    Cancelled,
    Exhausted,
}

async fn retry_wait(
    reconnects: &mut u8,
    policy: &RetryPolicy,
    cancel: &mut watch::Receiver<bool>,
    transcript: &Mutex<Transcript>,
    session: u64,
    notifier: &Notifier,
) -> RetryWait {
    if *reconnects >= policy.max_reconnects {
        return RetryWait::Exhausted;
    }
    *reconnects = reconnects.saturating_add(1);
    let attempt = *reconnects;
    mutate(
        transcript,
        session,
        |t| t.reconnecting(session, attempt),
        notifier,
    );
    if wait_or_cancel(retry_delay(policy, attempt), cancel).await {
        RetryWait::Go
    } else {
        RetryWait::Cancelled
    }
}

#[allow(clippy::too_many_arguments)]
async fn run_session<P: ListenProvider>(
    provider: P,
    request: ListenRequest,
    mut audio: mpsc::Receiver<AudioChunk>,
    cancel: Cancel,
    transcript: Arc<Mutex<Transcript>>,
    notifier: Notifier,
    session: u64,
    sample_rate: u32,
    policy: RetryPolicy,
    translation: Option<TranslationSink>,
) {
    let mut cancel = cancel.subscribe();
    let ready = {
        let state = transcript.lock().unwrap_or_else(|e| e.into_inner());
        state.ready(session)
    };
    if !ready {
        return;
    }
    if *cancel.borrow() {
        mutate(&transcript, session, |t| t.stop(session), &notifier);
        return;
    }
    let mut reconnects: u8 = 0;
    loop {
        let connecting = provider.connect(&request);
        tokio::pin!(connecting);
        let attempt = tokio::select! {
            biased;
            _ = wait_cancelled(&mut cancel) => {
                mutate(&transcript, session, |t| t.stop(session), &notifier);
                return;
            }
            result = tokio::time::timeout(policy.connect_timeout, &mut connecting) => result,
        };
        let (mut reader, mut writer) = match attempt {
            Ok(Ok(pair)) => pair,
            Ok(Err(failure)) => {
                discard_queued(&mut audio, &transcript, session, &notifier);
                if !failure.retryable() {
                    fail_terminal(
                        &transcript,
                        session,
                        failure.message(),
                        &notifier,
                        translation.as_ref(),
                    );
                    return;
                }
                match retry_wait(
                    &mut reconnects,
                    &policy,
                    &mut cancel,
                    &transcript,
                    session,
                    &notifier,
                )
                .await
                {
                    RetryWait::Go => continue,
                    RetryWait::Cancelled => {
                        mutate(&transcript, session, |t| t.stop(session), &notifier);
                        return;
                    }
                    RetryWait::Exhausted => {
                        fail_terminal(
                            &transcript,
                            session,
                            LOST_AFTER_RETRIES,
                            &notifier,
                            translation.as_ref(),
                        );
                        return;
                    }
                }
            }
            Err(_) => {
                discard_queued(&mut audio, &transcript, session, &notifier);
                match retry_wait(
                    &mut reconnects,
                    &policy,
                    &mut cancel,
                    &transcript,
                    session,
                    &notifier,
                )
                .await
                {
                    RetryWait::Go => continue,
                    RetryWait::Cancelled => {
                        mutate(&transcript, session, |t| t.stop(session), &notifier);
                        return;
                    }
                    RetryWait::Exhausted => {
                        fail_terminal(
                            &transcript,
                            session,
                            LOST_AFTER_RETRIES,
                            &notifier,
                            translation.as_ref(),
                        );
                        return;
                    }
                }
            }
        };
        // Never replay audio captured before this connection was open.
        discard_queued(&mut audio, &transcript, session, &notifier);
        mutate(&transcript, session, |t| t.listening(session), &notifier);
        let mut dedupe = Dedupe::default();
        let mut sent_samples: u64 = 0;
        let mut last_received = Instant::now();
        let mut last_audio_or_keepalive = Instant::now();
        let mut ticker = interval_at(Instant::now() + policy.ping_interval, policy.ping_interval);
        ticker.set_missed_tick_behavior(MissedTickBehavior::Skip);
        let mut disconnected = false;
        while !disconnected {
            tokio::select! {
                biased;
                _ = wait_cancelled(&mut cancel) => {
                    mutate(&transcript, session, |t| t.stop(session), &notifier);
                    return;
                }
                frame = reader.next() => {
                    match frame {
                        Frame::Text(text) => {
                            last_received = Instant::now();
                            handle_provider_text(
                                &text,
                                session,
                                &mut dedupe,
                                sent_samples,
                                sample_rate,
                                &transcript,
                                &notifier,
                                translation.as_ref(),
                            );
                        }
                        Frame::Activity => last_received = Instant::now(),
                        Frame::Closed => disconnected = true,
                    }
                }
                chunk = audio.recv() => {
                    let Some(chunk) = chunk else {
                        mutate(&transcript, session, |t| t.stop(session), &notifier);
                        return;
                    };
                    if chunk.conversation != transcript.lock().unwrap_or_else(|e| e.into_inner()).conversation {
                        continue;
                    }
                    let sending = writer.send_audio(&chunk.bytes);
                    tokio::pin!(sending);
                    let result = tokio::select! {
                        biased;
                        _ = wait_cancelled(&mut cancel) => {
                            mutate(&transcript, session, |t| t.stop(session), &notifier);
                            return;
                        }
                        result = tokio::time::timeout(policy.send_timeout, &mut sending) => result,
                    };
                    if matches!(result, Ok(Ok(()))) {
                        sent_samples = sent_samples.saturating_add(u64::from(chunk.frames));
                        let next_sent_ms =
                            sent_samples.saturating_mul(1000) / u64::from(sample_rate.max(1));
                        let mut state = transcript.lock().unwrap_or_else(|e| e.into_inner());
                        state.record_sent(next_sent_ms, chunk.conversation);
                        last_audio_or_keepalive = Instant::now();
                    } else {
                        // The dequeued chunk was not confirmed sent; count it once.
                        mutate(
                            &transcript,
                            session,
                            |t| t.add_dropped(session, u64::from(chunk.frames)),
                            &notifier,
                        );
                        disconnected = true;
                    }
                }
                _ = ticker.tick() => {
                    let now = Instant::now();
                    if now.duration_since(last_received) >= policy.watchdog {
                        disconnected = true;
                        continue;
                    }
                    let keepalive =
                        now.duration_since(last_audio_or_keepalive) >= policy.keepalive_after;
                    let sending = async {
                        writer.send_ping().await?;
                        if keepalive {
                            writer.send_control(KEEPALIVE).await?;
                        }
                        Ok::<(), ()>(())
                    };
                    tokio::pin!(sending);
                    let result = tokio::select! {
                        biased;
                        _ = wait_cancelled(&mut cancel) => {
                            mutate(&transcript, session, |t| t.stop(session), &notifier);
                            return;
                        }
                        result = tokio::time::timeout(policy.send_timeout, &mut sending) => result,
                    };
                    if matches!(result, Ok(Ok(()))) {
                        if keepalive {
                            last_audio_or_keepalive = Instant::now();
                        }
                    } else {
                        disconnected = true;
                    }
                }
            }
        }
        drop(reader);
        drop(writer);
        if let Some(sink) = &translation {
            sink.partial(None);
        }
        discard_queued(&mut audio, &transcript, session, &notifier);
        match retry_wait(
            &mut reconnects,
            &policy,
            &mut cancel,
            &transcript,
            session,
            &notifier,
        )
        .await
        {
            RetryWait::Go => {}
            RetryWait::Cancelled => {
                mutate(&transcript, session, |t| t.stop(session), &notifier);
                return;
            }
            RetryWait::Exhausted => {
                fail_terminal(
                    &transcript,
                    session,
                    LOST_AFTER_RETRIES,
                    &notifier,
                    translation.as_ref(),
                );
                return;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::credentials::{KEY_INVALID, KEY_MISSING, check_key};
    use crate::translation::{TranslationPhase, TranslationState, test_sink};
    use std::collections::VecDeque;
    use tokio::sync::mpsc::UnboundedSender;

    fn started(session: u64) -> (Arc<Mutex<Transcript>>, Notifier) {
        let state = Arc::new(Mutex::new(Transcript::default()));
        state.lock().unwrap().start_session(session);
        let notifier = Notifier::default();
        mutate(&state, session, |t| t.begin(session), &notifier);
        mutate(&state, session, |t| t.listening(session), &notifier);
        (state, notifier)
    }

    fn result_json(final_: bool, start: f64, duration: f64, text: &str) -> String {
        format!(
            r#"{{"type":"Results","start":{start},"duration":{duration},"is_final":{final_},"channel":{{"alternatives":[{{"transcript":"{text}"}}]}}}}"#
        )
    }

    #[test]
    fn provider_messages_are_parsed_and_unknown_or_malformed_ones_are_ignored() {
        let parsed = parse_message(&result_json(false, 0.25, 0.5, "hello"));
        assert_eq!(
            parsed,
            ProviderMessage::Result(ParsedResult {
                turns: vec![],
                is_final: false,
                start_ms: 250,
                duration_ms: 500,
                last_word_end_ms: None,
                text: "hello".into(),
            })
        );
        assert_eq!(
            parse_message(r#"{"type":"Error","variant":"SchemaError","description":"raw"}"#),
            ProviderMessage::Error
        );
        assert_eq!(
            parse_message(r#"{"type":"Metadata","duration":0}"#),
            ProviderMessage::Ignored
        );
        assert_eq!(parse_message("not json"), ProviderMessage::Ignored);
        assert_eq!(
            parse_message(r#"{"type":"Results","start":-1,"duration":1}"#),
            ProviderMessage::Ignored
        );
        for huge in ["1e30", "1e16", "9007199254740992"] {
            assert_eq!(
                parse_message(&format!(
                    r#"{{"type":"Results","start":{huge},"duration":0.1,"channel":{{"alternatives":[{{"transcript":"x"}}]}}}}"#
                )),
                ProviderMessage::Ignored,
                "unsafe timestamp {huge} must be rejected before IPC"
            );
            assert_eq!(
                parse_message(&format!(
                    r#"{{"type":"Results","start":0.1,"duration":{huge},"channel":{{"alternatives":[{{"transcript":"x"}}]}}}}"#
                )),
                ProviderMessage::Ignored
            );
        }
        assert_eq!(
            parse_message(r#"{"type":"Results","start":0,"duration":1}"#),
            ProviderMessage::Ignored
        );
        let parsed = parse_message(&result_json(true, 0.0, 1.0, "x"));
        let ProviderMessage::Result(r) = parsed else {
            panic!("expected result");
        };
        assert!(r.is_final);
        assert_eq!(r.text, "x");
    }

    #[test]
    fn finals_dedupe_by_segment_timing_not_text_and_latency_uses_interim_cursor() {
        let (state, notifier) = started(1);
        let mut dedupe = Dedupe::default();
        let mut t = state.lock().unwrap();
        assert!(t.apply_result(
            1,
            ParsedResult {
                turns: vec![],
                is_final: false,
                start_ms: 100,
                duration_ms: 200,
                last_word_end_ms: None,
                text: "helo".into(),
            },
            500,
            &mut dedupe,
        ));
        assert_eq!(t.partial.as_deref(), Some("helo"));
        assert_eq!(t.latency_ms, Some(200));
        assert!(t.apply_result(
            1,
            ParsedResult {
                turns: vec![],
                is_final: true,
                start_ms: 100,
                duration_ms: 200,
                last_word_end_ms: None,
                text: "hello".into(),
            },
            900,
            &mut dedupe,
        ));
        assert_eq!(t.partial, None);
        assert_eq!(t.latency_ms, Some(200), "finals do not update interim lag");
        assert_eq!(t.finals.len(), 1);
        assert_eq!(t.finals[0].text, "hello");
        let first_id = t.finals[0].id;
        // Duplicate final for the same segment is ignored even if text changed.
        assert!(!t.apply_result(
            1,
            ParsedResult {
                turns: vec![],
                is_final: true,
                start_ms: 100,
                duration_ms: 200,
                last_word_end_ms: None,
                text: "hello.".into(),
            },
            900,
            &mut dedupe,
        ));
        assert_eq!(t.finals.len(), 1);
        // The same spoken words at another time are a distinct segment.
        assert!(t.apply_result(
            1,
            ParsedResult {
                turns: vec![],
                is_final: true,
                start_ms: 800,
                duration_ms: 300,
                last_word_end_ms: None,
                text: "hello".into(),
            },
            1400,
            &mut dedupe,
        ));
        assert_eq!(t.finals.len(), 2);
        assert_ne!(t.finals[1].id, first_id);
        assert_eq!(t.finals[1].start_ms, 800);
        assert!(t.apply_result(
            1,
            ParsedResult {
                turns: vec![],
                is_final: false,
                start_ms: 1200,
                duration_ms: 100,
                last_word_end_ms: None,
                text: "next".into(),
            },
            1200,
            &mut dedupe,
        ));
        assert_eq!(
            t.latency_ms,
            Some(0),
            "latency saturates when audio cursor is behind"
        );
        assert_eq!(t.partial.as_deref(), Some("next"));
        assert!(t.apply_result(
            1,
            ParsedResult {
                turns: vec![],
                is_final: true,
                start_ms: 1200,
                duration_ms: 100,
                last_word_end_ms: None,
                text: String::new(),
            },
            1200,
            &mut dedupe,
        ));
        assert_eq!(t.partial, None);
        assert_eq!(t.finals.len(), 2);
        drop(notifier);
        drop(t);
    }

    #[test]
    fn stale_sessions_and_provider_errors_are_isolated_and_have_safe_messages() {
        let (state, _notifier) = started(2);
        let mut dedupe = Dedupe::default();
        let mut t = state.lock().unwrap();
        assert!(!t.apply_result(
            1,
            ParsedResult {
                turns: vec![],
                is_final: true,
                start_ms: 0,
                duration_ms: 100,
                last_word_end_ms: None,
                text: "stale".into(),
            },
            100,
            &mut dedupe,
        ));
        assert!(t.finals.is_empty());
        assert!(t.provider_error(2));
        assert_eq!(t.error, Some(PROVIDER_ERROR));
        assert!(t.apply_result(
            2,
            ParsedResult {
                turns: vec![],
                is_final: false,
                start_ms: 0,
                duration_ms: 100,
                last_word_end_ms: None,
                text: "fresh".into(),
            },
            300,
            &mut dedupe,
        ));
        assert_eq!(t.error, None);
        assert_eq!(t.partial.as_deref(), Some("fresh"));
        // A stop after failure clears the error but keeps completed finals.
        t.finals.push(FinalSegment {
            connection: 0,
            speaker: None,
            captured_at: 0,
            id: 1,
            text: "kept".into(),
            start_ms: 0,
            duration_ms: 10,
        });
        assert!(t.stop(2));
        assert_eq!(t.phase, TranscribePhase::Off);
        assert_eq!(t.partial, None);
        assert_eq!(t.error, None);
        assert_eq!(t.finals.len(), 1);
        assert!(!t.stop(2));
        assert!(!t.begin(2), "stopped transcript cannot begin again");
        assert!(!t.begin(1), "old session cannot revive another transcript");
        t.start_session(3);
        assert!(t.begin(3), "a new capture session can begin");
    }

    #[test]
    fn finals_are_bounded_to_the_latest_window() {
        let (state, _notifier) = started(1);
        let mut dedupe = Dedupe::default();
        let mut t = state.lock().unwrap();
        for index in 0..(MAX_FINALS as u64 + 5) {
            assert!(t.apply_result(
                1,
                ParsedResult {
                    turns: vec![],
                    is_final: true,
                    start_ms: index * 100,
                    duration_ms: 50,
                    last_word_end_ms: None,
                    text: format!("segment {index}"),
                },
                index * 100 + 50,
                &mut dedupe,
            ));
        }
        assert_eq!(t.finals.len(), MAX_FINALS);
        assert_eq!(t.finals[0].start_ms, 500);
        assert!(t.finals.last().unwrap().text.ends_with("104"));
    }

    #[test]
    fn key_validation_never_echoes_the_value_and_url_is_fixed() {
        assert_eq!(check_key(None), Err(KEY_MISSING));
        assert_eq!(check_key(Some("   ")), Err(KEY_MISSING));
        assert_eq!(check_key(Some("bad key")), Err(KEY_INVALID));
        assert_eq!(check_key(Some("bad\nkey")), Err(KEY_INVALID));
        assert_eq!(check_key(Some(" test-key ")), Ok("test-key".into()));
        assert!(listen_url(48000, Language::Es).contains("&language=es&"));
        let url = listen_url(48000, Language::En);
        assert!(url.starts_with("wss://api.deepgram.com/v1/listen?"));
        for part in [
            "model=nova-3",
            "language=en",
            "encoding=linear16",
            "sample_rate=48000",
            "channels=1",
            "interim_results=true",
            "mip_opt_out=true",
        ] {
            assert!(url.contains(part), "missing {part}");
        }
        assert!(!url.contains("token"));
    }

    #[test]
    fn mono_linear16_downmixes_stereo_clips_and_preserves_frame_count() {
        let (bytes, frames) = linear16_mono(&[1.0, -1.0, 0.5, 0.5, -2.0, -2.0], 2);
        assert_eq!(frames, 3);
        assert_eq!(
            bytes,
            [
                0i16.to_le_bytes(),
                16384i16.to_le_bytes(),
                (-i16::MAX).to_le_bytes(),
            ]
            .concat()
        );
        assert_eq!(linear16_mono(&[0.0, 0.0], 0), (Vec::new(), 0));
    }

    #[test]
    fn full_audio_queue_drops_whole_chunks_and_counts_frames() {
        let state = Arc::new(Mutex::new(Transcript::default()));
        state.lock().unwrap().start_session(1);
        let notifier = Notifier::default();
        mutate(&state, 1, |t| t.begin(1), &notifier);
        let (audio, _rx) = mpsc::channel(AUDIO_QUEUE_CHUNKS);
        let session = Session {
            audio,
            cancel: Cancel::default(),
            thread: None,
            transcript: Arc::clone(&state),
            notifier,
            session: 1,
        };
        for _ in 0..AUDIO_QUEUE_CHUNKS {
            session.push_samples(&[0.25, 0.25], 2, 0);
        }
        assert_eq!(state.lock().unwrap().dropped_frames, 0);
        session.push_samples(&[0.25, 0.25], 2, 0);
        assert_eq!(state.lock().unwrap().dropped_frames, 1);
    }

    struct FakeHandle {
        incoming: UnboundedSender<Frame>,
        sent: mpsc::UnboundedReceiver<Sent>,
    }

    enum Sent {
        Audio(Vec<u8>),
        Control(Instant),
        Ping(Instant),
        SendStarted,
    }

    #[derive(Clone, Default)]
    enum SendMode {
        #[default]
        Normal,
        FailAfter(Arc<tokio::sync::Notify>),
        FinishAfter(Arc<tokio::sync::Notify>),
        Hang,
    }

    struct FakeReader {
        incoming: mpsc::UnboundedReceiver<Frame>,
    }

    struct FakeWriter {
        sent: UnboundedSender<Sent>,
        mode: SendMode,
    }

    impl ListenReader for FakeReader {
        async fn next(&mut self) -> Frame {
            self.incoming.recv().await.unwrap_or(Frame::Closed)
        }
    }

    impl ListenWriter for FakeWriter {
        async fn send_audio(&mut self, bytes: &[u8]) -> Result<(), ()> {
            match &self.mode {
                SendMode::Normal => self.sent.send(Sent::Audio(bytes.to_vec())).map_err(|_| ()),
                SendMode::FinishAfter(notify) => {
                    let _ = self.sent.send(Sent::SendStarted);
                    notify.notified().await;
                    Ok(())
                }
                SendMode::FailAfter(notify) => {
                    let _ = self.sent.send(Sent::SendStarted);
                    notify.notified().await;
                    Err(())
                }
                SendMode::Hang => {
                    let _ = self.sent.send(Sent::SendStarted);
                    std::future::pending::<()>().await;
                    Ok(())
                }
            }
        }

        async fn send_control(&mut self, text: &'static str) -> Result<(), ()> {
            assert_eq!(text, KEEPALIVE);
            self.sent
                .send(Sent::Control(tokio::time::Instant::now()))
                .map_err(|_| ())
        }

        async fn send_ping(&mut self) -> Result<(), ()> {
            self.sent
                .send(Sent::Ping(tokio::time::Instant::now()))
                .map_err(|_| ())
        }
    }

    struct FakeProvider {
        outcomes: Arc<Mutex<VecDeque<Result<(), ConnectFailure>>>>,
        requests: Arc<Mutex<Vec<String>>>,
        handles: mpsc::UnboundedSender<FakeHandle>,
        send_mode: SendMode,
    }

    impl ListenProvider for FakeProvider {
        type Reader = FakeReader;
        type Writer = FakeWriter;

        async fn connect(
            &self,
            request: &ListenRequest,
        ) -> Result<(Self::Reader, Self::Writer), ConnectFailure> {
            self.requests.lock().unwrap().push(request.url.clone());
            let outcome = self.outcomes.lock().unwrap().pop_front().unwrap_or(Ok(()));
            outcome?;
            let (incoming_tx, incoming_rx) = mpsc::unbounded_channel();
            let (sent_tx, sent_rx) = mpsc::unbounded_channel();
            self.handles
                .send(FakeHandle {
                    incoming: incoming_tx,
                    sent: sent_rx,
                })
                .unwrap();
            Ok((
                FakeReader {
                    incoming: incoming_rx,
                },
                FakeWriter {
                    sent: sent_tx,
                    mode: self.send_mode.clone(),
                },
            ))
        }
    }

    fn test_policy() -> RetryPolicy {
        RetryPolicy {
            max_reconnects: 2,
            connect_timeout: Duration::from_millis(100),
            send_timeout: Duration::from_millis(100),
            retry_base: Duration::from_millis(20),
            ping_interval: Duration::from_secs(60),
            watchdog: Duration::from_secs(60),
            keepalive_after: Duration::from_secs(60),
        }
    }

    struct Harness {
        audio: mpsc::Sender<AudioChunk>,
        cancel: Option<Cancel>,
        handles: mpsc::UnboundedReceiver<FakeHandle>,
        requests: Arc<Mutex<Vec<String>>>,
        state: Arc<Mutex<Transcript>>,
        task: tokio::task::JoinHandle<()>,
    }

    fn spawn_session(outcomes: Vec<Result<(), ConnectFailure>>, policy: RetryPolicy) -> Harness {
        spawn_session_with_mode(outcomes, policy, SendMode::Normal)
    }

    fn spawn_session_with_mode(
        outcomes: Vec<Result<(), ConnectFailure>>,
        policy: RetryPolicy,
        send_mode: SendMode,
    ) -> Harness {
        let (audio, audio_rx) = mpsc::channel(AUDIO_QUEUE_CHUNKS);
        let cancel = Cancel::default();
        let (handles_tx, handles_rx) = mpsc::unbounded_channel();
        let outcomes = Arc::new(Mutex::new(outcomes.into()));
        let requests = Arc::new(Mutex::new(Vec::new()));
        let provider = FakeProvider {
            outcomes,
            requests: Arc::clone(&requests),
            handles: handles_tx,
            send_mode,
        };
        let state = Arc::new(Mutex::new(Transcript::default()));
        {
            let mut transcript = state.lock().unwrap();
            transcript.start_session(1);
            assert!(transcript.begin(1));
        }
        let notifier = Notifier::default();
        let request = ListenRequest {
            url: listen_url(16000, Language::En),
            key: "synthetic-key".into(),
        };
        let worker_state = Arc::clone(&state);
        let task = tokio::spawn(run_session(
            provider,
            request,
            audio_rx,
            cancel.clone(),
            worker_state,
            notifier,
            1,
            16000,
            policy,
            None,
        ));
        Harness {
            audio,
            cancel: Some(cancel),
            handles: handles_rx,
            requests,
            state,
            task,
        }
    }

    fn chunk(marker: u8) -> AudioChunk {
        AudioChunk {
            conversation: 0,
            bytes: vec![marker; 4],
            frames: 1600, // 100 ms at 16 kHz
        }
    }

    async fn next_handle(handles: &mut mpsc::UnboundedReceiver<FakeHandle>) -> FakeHandle {
        tokio::time::timeout(Duration::from_secs(1), handles.recv())
            .await
            .expect("connection timed out")
            .expect("missing connection")
    }

    async fn wait_until(mut condition: impl FnMut() -> bool) {
        tokio::time::timeout(Duration::from_secs(1), async {
            while !condition() {
                tokio::time::sleep(Duration::from_millis(2)).await;
            }
        })
        .await
        .expect("condition timed out");
    }

    async fn expect_audio(sent: &mut mpsc::UnboundedReceiver<Sent>) -> Vec<u8> {
        match tokio::time::timeout(Duration::from_secs(1), sent.recv())
            .await
            .expect("audio timed out")
        {
            Some(Sent::Audio(bytes)) => bytes,
            _ => panic!("expected audio frame"),
        }
    }

    #[tokio::test]
    async fn clear_during_send_excludes_the_late_final_without_reconnecting() {
        let release = Arc::new(tokio::sync::Notify::new());
        let mut h = spawn_session_with_mode(
            vec![Ok(())],
            test_policy(),
            SendMode::FinishAfter(release.clone()),
        );
        let mut handle = next_handle(&mut h.handles).await;
        wait_until(|| h.state.lock().unwrap().phase == TranscribePhase::Listening).await;
        h.audio.send(chunk(1)).await.unwrap();
        wait_send_started(&mut handle.sent).await;
        h.state.lock().unwrap().clear_conversation();
        release.notify_one();
        handle
            .incoming
            .send(Frame::Text(result_json(true, 0.0, 0.1, "Old")))
            .unwrap();
        handle
            .incoming
            .send(Frame::Text(result_json(true, 0.1, 0.1, "New")))
            .unwrap();
        wait_until(|| {
            h.state
                .lock()
                .unwrap()
                .finals
                .last()
                .is_some_and(|line| line.text == "New")
        })
        .await;
        assert_eq!(h.state.lock().unwrap().finals.len(), 1);
        assert_eq!(h.requests.lock().unwrap().len(), 1);
        h.cancel.take().unwrap().cancel();
        h.task.await.unwrap();
    }

    #[tokio::test]
    async fn clear_excludes_audio_queued_before_the_boundary() {
        let mut h = spawn_session(vec![Ok(())], test_policy());
        let mut handle = next_handle(&mut h.handles).await;
        wait_until(|| h.state.lock().unwrap().phase == TranscribePhase::Listening).await;
        // No yield: the first chunk is still queued at the time of the reset.
        h.audio.try_send(chunk(1)).unwrap();
        h.state.lock().unwrap().clear_conversation();
        h.audio
            .try_send(AudioChunk {
                conversation: 1,
                ..chunk(2)
            })
            .unwrap();
        let first = expect_audio(&mut handle.sent).await;
        assert_eq!(first, vec![2; 4]);
        h.cancel.take().unwrap().cancel();
        h.task.await.unwrap();
    }

    #[tokio::test]
    async fn clear_keeps_the_connection_and_rejects_delayed_words() {
        let mut h = spawn_session(vec![Ok(())], test_policy());
        let mut handle = next_handle(&mut h.handles).await;
        wait_until(|| h.state.lock().unwrap().phase == TranscribePhase::Listening).await;
        h.audio.send(chunk(1)).await.unwrap();
        expect_audio(&mut handle.sent).await;
        wait_until(|| h.state.lock().unwrap().sent_ms == 100).await;
        h.state.lock().unwrap().clear_conversation();
        handle
            .incoming
            .send(Frame::Text(result_json(true, 0.0, 0.09, "Old")))
            .unwrap();
        h.audio
            .send(AudioChunk {
                conversation: 1,
                ..chunk(2)
            })
            .await
            .unwrap();
        expect_audio(&mut handle.sent).await;
        let mixed = serde_json::json!({
            "type":"Results","is_final":true,"start":0,"duration":0.2,
            "channel":{"alternatives":[{"transcript":"Old new","words":[
                {"word":"Old","start":0}, {"word":"new","start":0.11}
            ]}]}
        });
        handle
            .incoming
            .send(Frame::Text(mixed.to_string()))
            .unwrap();
        wait_until(|| !h.state.lock().unwrap().finals.is_empty()).await;
        let state = h.state.lock().unwrap().clone();
        assert_eq!(state.finals.len(), 1);
        assert_eq!(state.finals[0].text, "new");
        assert_eq!(h.requests.lock().unwrap().len(), 1);
        h.cancel.take().unwrap().cancel();
        h.task.await.unwrap();
    }

    #[tokio::test]
    async fn synthetic_stream_delivers_partials_finals_latency_and_dedupes() {
        let mut h = spawn_session(vec![Ok(())], test_policy());
        let mut handle = next_handle(&mut h.handles).await;
        wait_until(|| h.state.lock().unwrap().phase == TranscribePhase::Listening).await;
        let url = h.requests.lock().unwrap()[0].clone();
        assert!(url.contains("mip_opt_out=true"));
        assert!(url.contains("language=en"));
        assert!(url.contains("sample_rate=16000"));
        for index in 0..5 {
            h.audio.send(chunk(index)).await.unwrap();
            assert_eq!(expect_audio(&mut handle.sent).await, vec![index; 4]);
        }
        handle
            .incoming
            .send(Frame::Text(result_json(false, 0.1, 0.2, "helo")))
            .unwrap();
        wait_until(|| h.state.lock().unwrap().partial.as_deref() == Some("helo")).await;
        let state = h.state.lock().unwrap().clone();
        assert_eq!(state.phase, TranscribePhase::Listening);
        assert_eq!(
            state.latency_ms,
            Some(200),
            "500 ms sent - 300 ms segment end"
        );
        handle
            .incoming
            .send(Frame::Text(result_json(true, 0.1, 0.2, "hello")))
            .unwrap();
        wait_until(|| h.state.lock().unwrap().finals.len() == 1).await;
        handle
            .incoming
            .send(Frame::Text(result_json(true, 0.1, 0.2, "hello")))
            .unwrap();
        handle
            .incoming
            .send(Frame::Text(result_json(true, 0.4, 0.2, "hello")))
            .unwrap();
        wait_until(|| h.state.lock().unwrap().finals.len() == 2).await;
        let state = h.state.lock().unwrap().clone();
        assert_eq!(state.partial, None);
        assert_eq!(state.finals[0].text, "hello");
        assert_eq!(state.finals[1].start_ms, 400);
        assert_ne!(state.finals[0].id, state.finals[1].id);
        h.cancel.take().unwrap().cancel();
        h.task.await.unwrap();
        let state = h.state.lock().unwrap().clone();
        assert_eq!(state.phase, TranscribePhase::Off);
        assert_eq!(state.finals.len(), 2);
    }

    #[tokio::test]
    async fn reconnect_discards_stale_audio_and_stops_after_bounded_retries() {
        let mut policy = test_policy();
        policy.retry_base = Duration::from_millis(40);
        let mut h = spawn_session(vec![Ok(()), Ok(()), Ok(())], policy);
        let mut first = next_handle(&mut h.handles).await;
        wait_until(|| h.state.lock().unwrap().phase == TranscribePhase::Listening).await;
        h.audio.send(chunk(1)).await.unwrap();
        assert_eq!(expect_audio(&mut first.sent).await, vec![1; 4]);
        // Peak provider output, then drop the connection.
        first
            .incoming
            .send(Frame::Text(result_json(false, 0.0, 0.1, "before")))
            .unwrap();
        wait_until(|| h.state.lock().unwrap().partial.is_some()).await;
        drop(first.incoming);
        wait_until(|| h.state.lock().unwrap().phase == TranscribePhase::Reconnecting).await;
        // Audio produced while disconnected must not be replayed on the new connection.
        h.audio.send(chunk(9)).await.unwrap();
        wait_until(|| h.state.lock().unwrap().latency_ms.is_none()).await;
        let mut second = next_handle(&mut h.handles).await;
        wait_until(|| h.state.lock().unwrap().phase == TranscribePhase::Listening).await;
        {
            let state = h.state.lock().unwrap().clone();
            assert_eq!(state.phase, TranscribePhase::Listening);
            assert_eq!(state.partial, None);
            assert_eq!(state.dropped_frames, 1600);
            assert!(state.reconnects >= 1);
        }
        h.audio.send(chunk(2)).await.unwrap();
        assert_eq!(expect_audio(&mut second.sent).await, vec![2; 4]);
        drop(second.incoming);
        let third = next_handle(&mut h.handles).await;
        wait_until(|| h.state.lock().unwrap().phase == TranscribePhase::Listening).await;
        drop(third.incoming);
        let outcome = tokio::time::timeout(Duration::from_secs(1), h.task)
            .await
            .expect("session did not stop after max retries");
        outcome.unwrap();
        let state = h.state.lock().unwrap().clone();
        assert_eq!(state.phase, TranscribePhase::Failed);
        assert_eq!(state.error, Some(LOST_AFTER_RETRIES));
        assert_eq!(h.requests.lock().unwrap().len(), 3);
    }

    #[tokio::test]
    async fn auth_failure_is_not_retried_and_retryable_connect_failures_are_bounded() {
        let h = spawn_session(vec![Err(ConnectFailure::Auth)], test_policy());
        h.task.await.unwrap();
        let state = h.state.lock().unwrap().clone();
        assert_eq!(state.phase, TranscribePhase::Failed);
        assert_eq!(state.error, Some(KEY_REJECTED));
        assert_eq!(h.requests.lock().unwrap().len(), 1);

        let mut policy = test_policy();
        policy.max_reconnects = 1;
        policy.retry_base = Duration::from_millis(1);
        let h = spawn_session(
            vec![
                Err(ConnectFailure::Network),
                Err(ConnectFailure::Network),
                Ok(()),
            ],
            policy,
        );
        h.task.await.unwrap();
        let state = h.state.lock().unwrap().clone();
        assert_eq!(state.phase, TranscribePhase::Failed);
        assert_eq!(h.requests.lock().unwrap().len(), 2);
    }

    #[tokio::test]
    async fn cancellation_during_reconnect_wait_is_prompt() {
        let mut policy = test_policy();
        policy.retry_base = Duration::from_secs(5);
        let mut h = spawn_session(vec![Ok(())], policy);
        let first = next_handle(&mut h.handles).await;
        wait_until(|| h.state.lock().unwrap().phase == TranscribePhase::Listening).await;
        drop(first.incoming);
        wait_until(|| h.state.lock().unwrap().phase == TranscribePhase::Reconnecting).await;
        h.cancel.take().unwrap().cancel();
        tokio::time::timeout(Duration::from_millis(200), h.task)
            .await
            .expect("cancel waited for reconnect backoff")
            .unwrap();
        let state = h.state.lock().unwrap().clone();
        assert_eq!(state.phase, TranscribePhase::Off);
        assert_eq!(h.requests.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn ping_activity_keeps_idle_stream_alive_and_silence_triggers_watchdog() {
        let mut policy = test_policy();
        policy.ping_interval = Duration::from_millis(10);
        policy.watchdog = Duration::from_millis(60);
        policy.keepalive_after = Duration::from_millis(15);
        let mut h = spawn_session(vec![Ok(())], policy);
        let first = next_handle(&mut h.handles).await;
        wait_until(|| h.state.lock().unwrap().phase == TranscribePhase::Listening).await;
        let FakeHandle { incoming, mut sent } = first;
        let mut saw_ping = false;
        let mut saw_keepalive = false;
        let started = Instant::now();
        let _ = tokio::time::timeout(Duration::from_millis(400), async {
            while let Some(message) = sent.recv().await {
                match message {
                    Sent::Ping(_) => {
                        saw_ping = true;
                        let _ = incoming.send(Frame::Activity);
                    }
                    Sent::Control(_) => saw_keepalive = true,
                    Sent::Audio(_) | Sent::SendStarted => {}
                }
                if saw_ping && saw_keepalive && started.elapsed() >= Duration::from_millis(100) {
                    break;
                }
            }
        })
        .await;
        assert!(saw_ping && saw_keepalive);
        assert_eq!(h.state.lock().unwrap().phase, TranscribePhase::Listening);
        assert_eq!(h.requests.lock().unwrap().len(), 1);
        h.cancel.take().unwrap().cancel();
        h.task.await.unwrap();

        let mut policy = test_policy();
        policy.ping_interval = Duration::from_millis(5);
        policy.watchdog = Duration::from_millis(25);
        let mut h = spawn_session(vec![Ok(())], policy);
        let _first = next_handle(&mut h.handles).await;
        wait_until(|| h.state.lock().unwrap().phase == TranscribePhase::Reconnecting).await;
        h.cancel.take().unwrap().cancel();
        tokio::time::timeout(Duration::from_millis(200), h.task)
            .await
            .expect("watchdog cancel timed out")
            .unwrap();
        assert_eq!(h.state.lock().unwrap().phase, TranscribePhase::Off);
    }

    #[test]
    fn authorization_header_is_marked_sensitive() {
        let header = authorization_header("synthetic-key").unwrap();
        assert!(header.is_sensitive());
        assert_eq!(header.to_str().unwrap(), "Token synthetic-key");
        assert!(authorization_header("bad\nkey").is_err());
    }

    #[test]
    fn enabled_start_fails_visibly_and_closed_sessions_never_resurrect() {
        let state = Arc::new(Mutex::new(Transcript::default()));
        {
            let mut t = state.lock().unwrap();
            t.start_session(1);
            assert!(
                t.begin(1),
                "enabled state is synchronous before worker creation"
            );
            assert_eq!(t.phase, TranscribePhase::Connecting);
        }
        let notifier = Notifier::default();
        let cancel = Cancel::default();
        let session = Session::start_with_key(
            1,
            16000,
            Arc::clone(&state),
            notifier.clone(),
            cancel,
            Err(KEY_MISSING),
            None,
        );
        assert!(session.is_none());
        {
            let t = state.lock().unwrap();
            assert_eq!(t.phase, TranscribePhase::Failed);
            assert_eq!(t.error, Some(KEY_MISSING));
        }
        assert!(mutate(&state, 1, |t| t.stop(1), &notifier));
        let closed_cancel = Cancel::default();
        closed_cancel.cancel();
        let canceled = Session::start_with_key(
            1,
            16000,
            Arc::clone(&state),
            notifier.clone(),
            closed_cancel,
            Ok("synthetic-key".into()),
            None,
        );
        assert!(canceled.is_none(), "canceled start must not spawn a worker");
        {
            let mut t = state.lock().unwrap();
            assert_eq!(t.phase, TranscribePhase::Off);
            assert!(!t.fail(1, "late failure"));
            assert!(!t.begin(1));
            assert_eq!(t.phase, TranscribePhase::Off);
            t.start_session(2);
            assert!(t.begin(2));
            assert!(t.fail(2, "new failure"));
            assert_eq!(t.phase, TranscribePhase::Failed);
        }
    }

    #[test]
    fn cancel_blocks_queued_sends_and_late_startup_samples() {
        let state = Arc::new(Mutex::new(Transcript::default()));
        state.lock().unwrap().start_session(1);
        let notifier = Notifier::default();
        assert!(mutate(&state, 1, |t| t.begin(1), &notifier));
        let (audio, mut rx) = mpsc::channel(AUDIO_QUEUE_CHUNKS);
        let cancel = Cancel::default();
        let session = Session {
            audio,
            cancel: cancel.clone(),
            thread: None,
            transcript: Arc::clone(&state),
            notifier,
            session: 1,
        };
        session.push_samples(&[0.25, 0.25], 2, 0);
        assert!(rx.try_recv().is_ok());
        cancel.cancel();
        session.push_samples(&[0.25, 0.25], 2, 0);
        session.push_samples(&[0.25, 0.25], 2, 0);
        assert!(rx.try_recv().is_err(), "no send may occur after cancel");
        let _ = session;
    }

    #[tokio::test]
    async fn canceled_session_never_connects_or_emits_late_results() {
        let (audio_tx, audio_rx) = mpsc::channel(1);
        let cancel = Cancel::default();
        let state = Arc::new(Mutex::new(Transcript::default()));
        {
            let mut t = state.lock().unwrap();
            t.start_session(1);
            assert!(t.begin(1));
        }
        cancel.cancel();
        let notifier = Notifier::default();
        let (handles_tx, mut handles_rx) = mpsc::unbounded_channel();
        let provider = FakeProvider {
            outcomes: Arc::new(Mutex::new(VecDeque::from([Ok(())]))),
            requests: Arc::new(Mutex::new(Vec::new())),
            handles: handles_tx,
            send_mode: SendMode::Normal,
        };
        run_session(
            provider,
            ListenRequest {
                url: listen_url(16000, Language::En),
                key: "synthetic-key".into(),
            },
            audio_rx,
            cancel,
            Arc::clone(&state),
            notifier,
            1,
            16000,
            test_policy(),
            None,
        )
        .await;
        assert!(handles_rx.try_recv().is_err());
        {
            let mut t = state.lock().unwrap();
            assert_eq!(t.phase, TranscribePhase::Off);
            assert!(!t.fail(1, "late failure"));
            assert!(!t.begin(1));
        }
        drop(audio_tx);
    }

    fn http_error(status: u16) -> ws::Error {
        let response: ws::http::Response<Option<Vec<u8>>> = ws::http::Response::builder()
            .status(status)
            .body(None)
            .unwrap();
        ws::Error::Http(Box::new(response))
    }

    #[test]
    fn http_errors_map_explicitly_to_safe_nonretryable_categories() {
        let cases = [
            (400, ConnectFailure::Config),
            (401, ConnectFailure::Auth),
            (402, ConnectFailure::Credits),
            (403, ConnectFailure::Auth),
            (404, ConnectFailure::Config),
            (429, ConnectFailure::RateLimit),
            (301, ConnectFailure::Redirect),
            (302, ConnectFailure::Redirect),
            (307, ConnectFailure::Redirect),
            (399, ConnectFailure::Redirect),
            (500, ConnectFailure::Network),
            (502, ConnectFailure::Network),
            (503, ConnectFailure::Network),
            (504, ConnectFailure::Network),
        ];
        for (status, expected) in cases {
            assert_eq!(
                connect_failure(http_error(status)),
                expected,
                "status {status}"
            );
        }
        let message = ConnectFailure::Credits.message().to_ascii_lowercase();
        assert!(
            message.contains("credit"),
            "402 message should mention credits: {message}"
        );
        assert!(message.contains("plan") && message.contains("billing"));
        assert!(
            !message.contains("invalid"),
            "402 must not assume invalid key"
        );
        for failure in [
            ConnectFailure::Auth,
            ConnectFailure::Credits,
            ConnectFailure::RateLimit,
            ConnectFailure::Config,
            ConnectFailure::Redirect,
        ] {
            assert!(!failure.retryable(), "{failure:?} must not retry");
        }
        assert!(ConnectFailure::Network.retryable());
    }

    #[tokio::test(start_paused = true)]
    async fn idle_pings_stay_one_second_and_keepalives_repeat_every_four_seconds() {
        let mut h = spawn_session(vec![Ok(())], RetryPolicy::default());
        let first = next_handle(&mut h.handles).await;
        for _ in 0..100 {
            if h.state.lock().unwrap().phase == TranscribePhase::Listening {
                break;
            }
            tokio::task::yield_now().await;
        }
        assert_eq!(h.state.lock().unwrap().phase, TranscribePhase::Listening);
        let FakeHandle { incoming, mut sent } = first;
        let mut pings = Vec::new();
        let mut controls = Vec::new();
        while controls.len() < 3 {
            match sent.recv().await.unwrap() {
                Sent::Ping(at) => {
                    pings.push(at);
                    let _ = incoming.send(Frame::Activity);
                }
                Sent::Control(at) => controls.push(at),
                Sent::Audio(_) | Sent::SendStarted => panic!("unexpected send while idle"),
            }
        }
        h.cancel.take().unwrap().cancel();
        h.task.await.unwrap();
        assert_eq!(
            pings.len(),
            12,
            "one ping per second, independent of keepalive"
        );
        for pair in pings.windows(2) {
            assert_eq!(pair[1] - pair[0], Duration::from_secs(1));
        }
        assert_eq!(
            controls[0] - pings[0],
            Duration::from_secs(3),
            "first KeepAlive at four seconds"
        );
        assert_eq!(controls[1] - controls[0], Duration::from_secs(4));
        assert_eq!(controls[2] - controls[1], Duration::from_secs(4));
        for control in &controls {
            assert!(pings.contains(control), "KeepAlive rides a ping tick");
        }
    }

    async fn wait_send_started(sent: &mut mpsc::UnboundedReceiver<Sent>) {
        match tokio::time::timeout(Duration::from_secs(1), sent.recv())
            .await
            .expect("send start timed out")
        {
            Some(Sent::SendStarted) => {}
            _ => panic!("expected send start"),
        }
    }

    #[tokio::test]
    async fn send_error_counts_dequeued_chunk_once_and_queued_chunks_once() {
        let release = Arc::new(tokio::sync::Notify::new());
        let mut policy = test_policy();
        policy.max_reconnects = 0;
        policy.send_timeout = Duration::from_secs(1);
        let mut h = spawn_session_with_mode(
            vec![Ok(())],
            policy,
            SendMode::FailAfter(Arc::clone(&release)),
        );
        let mut handle = next_handle(&mut h.handles).await;
        wait_until(|| h.state.lock().unwrap().phase == TranscribePhase::Listening).await;
        h.audio.send(chunk(1)).await.unwrap();
        wait_send_started(&mut handle.sent).await;
        h.audio.send(chunk(2)).await.unwrap();
        h.audio.send(chunk(3)).await.unwrap();
        release.notify_one();
        tokio::time::timeout(Duration::from_secs(1), h.task)
            .await
            .expect("session timed out")
            .unwrap();
        let state = h.state.lock().unwrap().clone();
        assert_eq!(state.phase, TranscribePhase::Failed);
        assert_eq!(state.dropped_frames, 3 * 1600);
    }

    #[tokio::test]
    async fn send_timeout_counts_dequeued_chunk_once_and_queued_chunks_once() {
        let mut policy = test_policy();
        policy.max_reconnects = 0;
        policy.send_timeout = Duration::from_millis(30);
        let mut h = spawn_session_with_mode(vec![Ok(())], policy, SendMode::Hang);
        let mut handle = next_handle(&mut h.handles).await;
        wait_until(|| h.state.lock().unwrap().phase == TranscribePhase::Listening).await;
        h.audio.send(chunk(1)).await.unwrap();
        wait_send_started(&mut handle.sent).await;
        h.audio.send(chunk(2)).await.unwrap();
        h.audio.send(chunk(3)).await.unwrap();
        tokio::time::timeout(Duration::from_secs(1), h.task)
            .await
            .expect("session timed out")
            .unwrap();
        let state = h.state.lock().unwrap().clone();
        assert_eq!(state.phase, TranscribePhase::Failed);
        assert_eq!(state.dropped_frames, 3 * 1600);
    }

    #[tokio::test]
    async fn intentional_cancel_during_send_does_not_count_dropped_frames() {
        let mut policy = test_policy();
        policy.send_timeout = Duration::from_secs(5);
        let mut h = spawn_session_with_mode(vec![Ok(())], policy, SendMode::Hang);
        let mut handle = next_handle(&mut h.handles).await;
        wait_until(|| h.state.lock().unwrap().phase == TranscribePhase::Listening).await;
        h.audio.send(chunk(1)).await.unwrap();
        wait_send_started(&mut handle.sent).await;
        h.audio.send(chunk(2)).await.unwrap();
        h.cancel.take().unwrap().cancel();
        tokio::time::timeout(Duration::from_millis(300), h.task)
            .await
            .expect("cancel waited for send timeout")
            .unwrap();
        let state = h.state.lock().unwrap().clone();
        assert_eq!(state.phase, TranscribePhase::Off);
        assert_eq!(state.dropped_frames, 0);
    }

    #[tokio::test]
    async fn live_translation_starts_before_any_final() {
        use crate::translation::{
            ParsedResponse, TranslationFailure, TranslationProvider, TranslationSession,
        };
        struct Probe(mpsc::Sender<String>);
        impl TranslationProvider for Probe {
            async fn translate(
                &self,
                _: &str,
                text: &str,
            ) -> Result<ParsedResponse, TranslationFailure> {
                self.0.try_send(text.to_owned()).unwrap();
                Ok(ParsedResponse {
                    text: "Estamos probando".into(),
                    usage: None,
                })
            }
        }
        let (tx, mut rx) = mpsc::channel(2);
        let (state, notifier) = started(1);
        let translations = Arc::new(Mutex::new(TranslationState::default()));
        translations.lock().unwrap().start_session(1, true);
        let mut worker = TranslationSession::start_with_provider(
            Probe(tx),
            Ok("synthetic".into()),
            1,
            translations.clone(),
            notifier.clone(),
            Cancel::default(),
            Duration::from_secs(2),
        )
        .unwrap();
        let sink = worker.sink(true).unwrap();
        handle_provider_text(
            &result_json(false, 0.0, 0.5, "We are testing"),
            1,
            &mut Dedupe::default(),
            0,
            16000,
            &state,
            &notifier,
            Some(&sink),
        );
        wait_until(|| translations.lock().unwrap().preview.as_deref() == Some("Estamos probando"))
            .await;
        assert_eq!(rx.try_recv().unwrap(), "We are testing");
        assert!(translations.lock().unwrap().segments.is_empty());
        handle_provider_text(
            &result_json(true, 0.0, 0.5, "We are testing"),
            1,
            &mut Dedupe::default(),
            0,
            16000,
            &state,
            &notifier,
            Some(&sink),
        );
        let translation = translations.lock().unwrap().clone();
        assert!(translation.preview.is_none());
        assert_eq!(translation.segments[0].text, "Estamos probando");
        assert_eq!(
            translation.segments[0].segment_id,
            state.lock().unwrap().finals[0].id
        );
        drop(worker);
        assert!(rx.try_recv().is_err());
    }

    #[test]
    fn speaker_changes_split_one_final_into_distinct_translation_jobs() {
        let (state, notifier) = started(1);
        state.lock().unwrap().diarize = true;
        let translations = Arc::new(Mutex::new(TranslationState::default()));
        translations.lock().unwrap().start_session(1, true);
        let (sink, mut queue) = test_sink(translations, notifier.clone(), Cancel::default(), 1);
        let mut dedupe = Dedupe::default();
        let mut result = serde_json::json!({
            "type":"Results", "is_final":true, "start":0, "duration":2,
            "channel":{"alternatives":[{"transcript":"Ready now? Yes. Next.", "words":[
                {"speaker":0,"word":"Ready","start":0,"end":0.3},
                {"speaker":0,"word":"now","punctuated_word":"now?","start":0.3,"end":0.5},
                {"speaker":1,"word":"Yes.","start":0.6,"end":0.8},
                {"speaker":2,"word":"Next.","start":1.0,"end":1.3}
            ]}]}
        });
        for _ in 0..2 {
            handle_provider_text(
                &result.to_string(),
                1,
                &mut dedupe,
                0,
                16000,
                &state,
                &notifier,
                Some(&sink),
            );
        }
        let segments = state.lock().unwrap().finals.clone();
        assert_eq!(segments.len(), 3);
        assert_eq!(segments[0].duration_ms, 500);
        for (index, expected) in ["Ready now?", "Yes.", "Next."].iter().enumerate() {
            let segment = &segments[index];
            assert_eq!(segment.speaker, Some(index as u16));
            assert_eq!(segment.text, *expected);
            let job = queue.try_recv().unwrap();
            assert_eq!(job.segment_id, segment.id);
            assert_eq!(job.text, *expected);
        }
        assert!(queue.try_recv().is_err());
        result["start"] = 3.into();
        result["channel"]["alternatives"][0]["words"][1]["speaker"] = (-1).into();
        handle_provider_text(
            &result.to_string(),
            1,
            &mut dedupe,
            0,
            16000,
            &state,
            &notifier,
            None,
        );
        let state = state.lock().unwrap();
        assert_eq!(state.finals[3].speaker, None);
        assert_eq!(state.finals[3].text, "Ready now? Yes. Next.");
    }

    #[test]
    fn final_transcript_path_enqueues_only_accepted_unique_finals_with_matching_ids() {
        let (state, notifier) = started(1);
        let translation_state = Arc::new(Mutex::new(TranslationState::default()));
        translation_state.lock().unwrap().start_session(1, true);
        let cancel = Cancel::default();
        let (sink, mut queue) = test_sink(
            Arc::clone(&translation_state),
            notifier.clone(),
            cancel.clone(),
            1,
        );
        let mut dedupe = Dedupe::default();
        let mut deliver = |final_: bool, start: f64, duration: f64, text: &str| {
            handle_provider_text(
                &result_json(final_, start, duration, text),
                1,
                &mut dedupe,
                0,
                16000,
                &state,
                &notifier,
                Some(&sink),
            );
        };
        deliver(false, 0.0, 0.5, "partial only");
        deliver(true, 0.5, 0.2, "");
        assert!(
            queue.try_recv().is_err(),
            "partial and empty final enqueue nothing"
        );
        deliver(true, 1.0, 0.5, "same words");
        deliver(true, 1.0, 0.5, "same words");
        deliver(true, 2.0, 0.5, "same words");
        let finals = state.lock().unwrap().finals.clone();
        assert_eq!(finals.len(), 2);
        assert_eq!(finals[0].text, "same words");
        assert_eq!(finals[1].text, "same words");
        assert_ne!(finals[0].id, finals[1].id);
        assert_eq!(finals[0].start_ms, 1000);
        assert_eq!(finals[1].start_ms, 2000);
        let first = queue.try_recv().unwrap();
        let second = queue.try_recv().unwrap();
        assert!(
            queue.try_recv().is_err(),
            "duplicates and partials must not enqueue"
        );
        assert_eq!(first.segment_id, finals[0].id);
        assert_eq!(first.text, "same words");
        assert_eq!(second.segment_id, finals[1].id);
        assert_eq!(second.text, "same words");
        assert_eq!(
            translation_state.lock().unwrap().phase,
            TranslationPhase::Active
        );
        assert!(!cancel.is_cancelled());
    }

    #[test]
    fn transcription_start_failure_terminates_translation_and_closes_sink() {
        let translation_state = Arc::new(Mutex::new(TranslationState::default()));
        translation_state.lock().unwrap().start_session(1, true);
        let notifier = Notifier::default();
        let cancel = Cancel::default();
        let (sink, mut queue) = test_sink(
            Arc::clone(&translation_state),
            notifier.clone(),
            cancel.clone(),
            1,
        );
        let transcript = Arc::new(Mutex::new(Transcript::default()));
        {
            let mut t = transcript.lock().unwrap();
            t.start_session(1);
            assert!(t.begin(1));
        }
        let session = Session::start_with_key(
            1,
            16000,
            Arc::clone(&transcript),
            notifier,
            cancel.clone(),
            Err(KEY_MISSING),
            Some(sink),
        );
        assert!(session.is_none());
        {
            let t = transcript.lock().unwrap();
            assert_eq!(t.phase, TranscribePhase::Failed);
            assert_eq!(t.error, Some(KEY_MISSING));
        }
        {
            let tr = translation_state.lock().unwrap();
            assert_eq!(tr.phase, TranslationPhase::Failed);
            assert_eq!(tr.error, Some(STT_UNAVAILABLE));
        }
        assert!(!cancel.is_cancelled());
        assert!(matches!(
            queue.try_recv(),
            Err(mpsc::error::TryRecvError::Disconnected)
        ));
    }

    #[tokio::test]
    async fn terminal_stt_failure_marks_translation_failed_without_cancelling_shared_token() {
        let translation_state = Arc::new(Mutex::new(TranslationState::default()));
        translation_state.lock().unwrap().start_session(1, true);
        let notifier = Notifier::default();
        let cancel = Cancel::default();
        let (sink, mut queue) = test_sink(
            Arc::clone(&translation_state),
            notifier.clone(),
            cancel.clone(),
            1,
        );
        let state = Arc::new(Mutex::new(Transcript::default()));
        {
            let mut t = state.lock().unwrap();
            t.start_session(1);
            assert!(t.begin(1));
        }
        let (_audio_tx, audio_rx) = mpsc::channel(1);
        let (handles_tx, mut handles_rx) = mpsc::unbounded_channel();
        let provider = FakeProvider {
            outcomes: Arc::new(Mutex::new(VecDeque::from([Err(ConnectFailure::Auth)]))),
            requests: Arc::new(Mutex::new(Vec::new())),
            handles: handles_tx,
            send_mode: SendMode::Normal,
        };
        run_session(
            provider,
            ListenRequest {
                url: listen_url(16000, Language::En),
                key: "synthetic-key".into(),
            },
            audio_rx,
            cancel.clone(),
            Arc::clone(&state),
            notifier,
            1,
            16000,
            test_policy(),
            Some(sink),
        )
        .await;
        assert!(handles_rx.try_recv().is_err());
        {
            let t = state.lock().unwrap();
            assert_eq!(t.phase, TranscribePhase::Failed);
            assert_eq!(t.error, Some(KEY_REJECTED));
        }
        {
            let tr = translation_state.lock().unwrap();
            assert_eq!(tr.phase, TranslationPhase::Failed);
            assert_eq!(tr.error, Some(STT_UNAVAILABLE));
        }
        assert!(!cancel.is_cancelled());
        assert!(matches!(
            queue.try_recv(),
            Err(mpsc::error::TryRecvError::Disconnected)
        ));
    }

    #[tokio::test]
    async fn reconnect_keeps_translation_active_until_retry_exhaustion_terminates_it() {
        let translation_state = Arc::new(Mutex::new(TranslationState::default()));
        translation_state.lock().unwrap().start_session(1, true);
        let notifier = Notifier::default();
        let cancel = Cancel::default();
        let (sink, mut queue) = test_sink(
            Arc::clone(&translation_state),
            notifier.clone(),
            cancel.clone(),
            1,
        );
        let state = Arc::new(Mutex::new(Transcript::default()));
        {
            let mut t = state.lock().unwrap();
            t.start_session(1);
            assert!(t.begin(1));
        }
        let mut policy = test_policy();
        policy.max_reconnects = 1;
        policy.retry_base = Duration::from_millis(10);
        let (_audio_tx, audio_rx) = mpsc::channel(1);
        let (handles_tx, mut handles_rx) = mpsc::unbounded_channel();
        let provider = FakeProvider {
            outcomes: Arc::new(Mutex::new(VecDeque::from([Ok(()), Ok(()), Ok(())]))),
            requests: Arc::new(Mutex::new(Vec::new())),
            handles: handles_tx,
            send_mode: SendMode::Normal,
        };
        let worker_state = Arc::clone(&state);
        let task = tokio::spawn(run_session(
            provider,
            ListenRequest {
                url: listen_url(16000, Language::En),
                key: "synthetic-key".into(),
            },
            audio_rx,
            cancel.clone(),
            worker_state,
            notifier,
            1,
            16000,
            policy,
            Some(sink),
        ));
        let first = next_handle(&mut handles_rx).await;
        wait_until(|| state.lock().unwrap().phase == TranscribePhase::Listening).await;
        drop(first.incoming);
        wait_until(|| state.lock().unwrap().phase == TranscribePhase::Reconnecting).await;
        assert_eq!(
            translation_state.lock().unwrap().phase,
            TranslationPhase::Active,
            "reconnect must not terminate translation"
        );
        let second = next_handle(&mut handles_rx).await;
        wait_until(|| state.lock().unwrap().phase == TranscribePhase::Listening).await;
        assert_eq!(
            translation_state.lock().unwrap().phase,
            TranslationPhase::Active
        );
        drop(second.incoming);
        tokio::time::timeout(Duration::from_secs(1), task)
            .await
            .expect("retry exhaustion did not finish STT")
            .unwrap();
        {
            let t = state.lock().unwrap();
            assert_eq!(t.phase, TranscribePhase::Failed);
            assert_eq!(t.error, Some(LOST_AFTER_RETRIES));
        }
        {
            let tr = translation_state.lock().unwrap();
            assert_eq!(tr.phase, TranslationPhase::Failed);
            assert_eq!(tr.error, Some(STT_UNAVAILABLE));
        }
        assert!(!cancel.is_cancelled());
        assert!(matches!(
            queue.try_recv(),
            Err(mpsc::error::TryRecvError::Disconnected)
        ));
    }

    fn parsed(f: bool, s: u64, dur: u64, end: Option<u64>, text: &str) -> ParsedResult {
        ParsedResult {
            turns: vec![],
            is_final: f,
            start_ms: s,
            duration_ms: dur,
            last_word_end_ms: end,
            text: text.into(),
        }
    }

    fn m(audio_ms: u64, final_count: u64, final_lag_ms_total: u64) -> TranscriptMetrics {
        TranscriptMetrics {
            audio_ms,
            final_count,
            final_lag_ms_total,
        }
    }

    fn pm(raw: &str) -> ParsedResult {
        match parse_message(raw) {
            ProviderMessage::Result(result) => result,
            _ => panic!("expected result"),
        }
    }

    macro_rules! run {
        ($t:expr, $d:expr, $r:expr, $s:expr) => {{
            let session = $t.session;
            $t.apply_result(session, $r, $s, &mut $d)
        }};
    }

    #[test]
    fn transcript_metrics_serialize_count_samples_and_aggregate_until_clear() {
        let (state, _notifier) = started(1);
        let mut t = state.lock().unwrap();
        let mut d = Dedupe::default();
        assert_eq!(
            serde_json::to_value(&*t).unwrap()["metrics"],
            serde_json::json!({"audio_ms": 0, "final_count": 0, "final_lag_ms_total": 0})
        );
        assert!(run!(t, d, parsed(false, 100, 200, Some(250), "helo"), 500));
        assert_eq!(
            (t.partial.as_deref(), t.latency_ms),
            (Some("helo"), Some(200))
        );
        assert_eq!(t.metrics, m(0, 0, 0));
        assert!(run!(t, d, parsed(true, 100, 200, Some(800), "hello"), 950));
        assert_eq!((t.metrics, t.latency_ms), (m(0, 1, 150), Some(200)));
        assert!(!run!(
            t,
            d,
            parsed(true, 100, 200, Some(100), "hello."),
            2000
        ));
        for (start, dur, end, text, sent) in [
            (400, 200, None, "none", 1000),
            (700, 200, Some(1600), "ahead", 1500),
            (1000, 100, Some(1500), "exact", 1500),
        ] {
            assert!(run!(t, d, parsed(true, start, dur, end, text), sent));
        }
        assert_eq!((t.finals.len(), t.metrics), (4, m(0, 2, 150)));
        t.diarize = true;
        let mut diarized = parsed(true, 1200, 300, Some(1400), "one two");
        diarized.turns = vec![
            Turn {
                speaker: 0,
                text: "one".into(),
                start_ms: 1200,
                end_ms: 1300,
            },
            Turn {
                speaker: 1,
                text: "two".into(),
                start_ms: 1300,
                end_ms: 1450,
            },
        ];
        assert!(run!(t, d, diarized, 1500));
        assert_eq!((t.finals.len(), t.metrics), (6, m(0, 3, 250)));
        assert!(run!(t, d, parsed(false, 1700, 100, None, "draft"), 2000));
        assert!(run!(t, d, parsed(true, 1700, 100, Some(1800), ""), 2000));
        assert_eq!(t.metrics, m(0, 3, 250));
        t.record_sent(400, 0);
        let aggregate = m(400, 3, 250);
        assert!(t.stop(1));
        t.start_session(2);
        assert_eq!((t.metrics, t.phase), (aggregate, TranscribePhase::Off));
        assert!(t.begin(2) && t.listening(2) && t.fail(2, "synthetic failure"));
        assert_eq!(t.metrics, aggregate);
        t.clear_conversation();
        assert_eq!(t.metrics, m(0, 0, 0));
        let conversation = t.conversation;
        t.record_sent(100, conversation);
        t.record_sent(250, conversation);
        assert_eq!(t.metrics, m(250, 0, 0));
        t.start_session(3);
        assert!(t.begin(3) && t.listening(3));
        t.record_sent(100, 0);
        t.metrics = m(u64::MAX - 4, u64::MAX, u64::MAX - 4);
        t.record_sent(200, 0);
        assert!(run!(t, d, parsed(true, 1800, 100, Some(100), "max"), 2000));
        assert_eq!(t.metrics, m(u64::MAX, u64::MAX, u64::MAX));
        assert_eq!(
            serde_json::to_value(&*t).unwrap()["metrics"],
            serde_json::json!({"audio_ms": u64::MAX, "final_count": u64::MAX, "final_lag_ms_total": u64::MAX})
        );
    }

    #[test]
    fn synthetic_results_parse_last_word_end_and_drive_metrics() {
        let res =
            |final_: bool, start: f64, duration: f64, text: &str, words: serde_json::Value| {
                serde_json::json!({
                    "type": "Results", "is_final": final_, "start": start, "duration": duration,
                    "channel": {"alternatives": [{"transcript": text, "words": words}]}
                })
                .to_string()
            };
        let w = |end: f64| serde_json::json!([{"word": "x", "end": end}]);
        let words = serde_json::json!([{"word":"a","end":0.4},{"word":"b","start":0.4,"end":0.8}]);
        let parsed = pm(&res(true, 0.1, 0.8, "hello there", words.clone()));
        assert!(parsed.turns.is_empty(), "microphone words have no speaker");
        assert_eq!(parsed.last_word_end_ms, Some(800));
        for invalid in [
            serde_json::json!([]),
            serde_json::json!([{"word": "x"}]),
            serde_json::json!([{"word": "x", "end": "0.9"}]),
            serde_json::json!([{"word": "x", "end": -0.1}]),
            serde_json::json!([{"word": "x", "end": 1e16}]),
            w(0.05),
            serde_json::json!([{"word": "x", "start": 0.4, "end": 0.2}]),
        ] {
            assert_eq!(
                pm(&res(true, 0.1, 0.8, "x", invalid)).last_word_end_ms,
                None
            );
        }
        assert_eq!(pm(r#"{"type":"Results","is_final":true,"start":0,"duration":1,"channel":{"alternatives":[{"transcript":"x"}]}}"#).last_word_end_ms, None);

        let (state, notifier) = started(1);
        let mut d = Dedupe::default();
        let send = |raw: String, d: &mut Dedupe| {
            handle_provider_text(&raw, 1, d, 16000, 16000, &state, &notifier, None);
        };
        send(res(false, 0.1, 0.6, "hello", w(0.7)), &mut d);
        {
            let t = state.lock().unwrap();
            assert_eq!(t.partial.as_deref(), Some("hello"));
            assert_eq!((t.latency_ms, t.metrics), (Some(300), m(0, 0, 0)));
        }
        send(res(true, 0.1, 0.8, "hello there", words), &mut d);
        {
            let t = state.lock().unwrap();
            assert_eq!((t.finals.len(), t.latency_ms), (1, Some(300)));
            assert_eq!(t.metrics, m(0, 1, 200));
        }
        send(res(true, 0.1, 0.8, "hello there", w(0.2)), &mut d);
        send(res(true, 0.9, 0.2, "bad", w(-0.1)), &mut d);
        send(res(true, 0.3, 0.1, "ahead", w(1.5)), &mut d);
        let t = state.lock().unwrap();
        assert_eq!(t.finals.len(), 3, "only the duplicate is rejected");
        assert_eq!(t.metrics, m(0, 1, 200));
    }

    #[tokio::test]
    async fn transcript_metrics_account_audio_across_connections_clear_and_stop() {
        let release = Arc::new(tokio::sync::Notify::new());
        let mode = SendMode::FinishAfter(Arc::clone(&release));
        let mut h = spawn_session_with_mode(vec![Ok(()), Ok(())], test_policy(), mode);
        let mut first = next_handle(&mut h.handles).await;
        wait_until(|| h.state.lock().unwrap().phase == TranscribePhase::Listening).await;
        let sequence_before = h.state.lock().unwrap().sequence;
        for (index, target) in [6u64, 12, 18, 25].into_iter().enumerate() {
            let mut small = chunk(index as u8);
            small.frames = 100;
            h.audio.send(small).await.unwrap();
            wait_send_started(&mut first.sent).await;
            release.notify_one();
            wait_until(|| h.state.lock().unwrap().metrics.audio_ms == target).await;
        }
        {
            let t = h.state.lock().unwrap();
            assert_eq!(
                (t.sent_ms, t.sequence),
                (25, sequence_before),
                "6+6+6+7 ms, no touch"
            );
        }
        drop(first.incoming);
        wait_until(|| h.state.lock().unwrap().phase == TranscribePhase::Reconnecting).await;
        let mut second = next_handle(&mut h.handles).await;
        wait_until(|| h.state.lock().unwrap().phase == TranscribePhase::Listening).await;
        assert_eq!(h.state.lock().unwrap().sent_ms, 0);
        h.audio.send(chunk(2)).await.unwrap();
        wait_send_started(&mut second.sent).await;
        release.notify_one();
        wait_until(|| h.state.lock().unwrap().metrics.audio_ms == 125).await;
        h.audio.send(chunk(3)).await.unwrap();
        wait_send_started(&mut second.sent).await;
        h.state.lock().unwrap().clear_conversation();
        assert_eq!(h.state.lock().unwrap().metrics, m(0, 0, 0));
        release.notify_one();
        wait_until(|| h.state.lock().unwrap().metrics.audio_ms == 100).await;
        let sequence_before_stop = {
            let t = h.state.lock().unwrap();
            assert_eq!(
                (t.sent_ms, t.cleared_ms, t.metrics.audio_ms),
                (200, 200, 100)
            );
            t.sequence
        };
        h.cancel.take().unwrap().cancel();
        h.task.await.unwrap();
        let t = h.state.lock().unwrap().clone();
        assert_eq!(t.metrics, m(100, 0, 0));
        let stopped = sequence_before_stop.wrapping_add(1);
        assert_eq!((t.phase, t.sequence), (TranscribePhase::Off, stopped));
    }
}
