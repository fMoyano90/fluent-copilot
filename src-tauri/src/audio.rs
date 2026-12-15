pub mod microphone;
pub mod system;

use cpal::traits::{DeviceTrait, StreamTrait};
use rtrb::{Producer, RingBuffer};
use serde::{Deserialize, Serialize};
use std::{
    hash::{BuildHasher, RandomState},
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicU8, AtomicU64, Ordering::Relaxed},
        mpsc,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

// Keep CoreAudio UIDs (which may include serial numbers) out of IPC.
fn device_key(id: &cpal::DeviceId) -> String {
    static HASHER: OnceLock<RandomState> = OnceLock::new();
    format!(
        "{:016x}",
        HASHER.get_or_init(RandomState::new).hash_one(id.id())
    )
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
    worker: Option<JoinHandle<()>>,
}

impl Slot {
    fn stop(&self) {
        self.meter.lock().unwrap_or_else(|e| e.into_inner()).stop();
        if let Some(worker) = &self.worker {
            worker.thread().unpark();
        }
    }

    fn start(
        &mut self,
        source: Source,
        selected: &str,
        changed: mpsc::SyncSender<()>,
        run: impl FnOnce(&Mutex<Meter>, &mpsc::SyncSender<()>) -> Result<(), &'static str>
        + Send
        + 'static,
    ) -> Result<(), &'static str> {
        let mut status = self.meter.lock().map_err(|_| "Meter unavailable")?;
        if !status.start() {
            return Err("Capture is already active or stopping.");
        }
        match source {
            Source::Mic => status.input = Some(selected.into()),
            Source::System => status.output = Some(selected.into()),
        }
        let meter = Arc::clone(&self.meter);
        let worker = thread::Builder::new().spawn(move || {
            let result =
                std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| run(&meter, &changed)))
                    .unwrap_or(Err("Audio worker stopped unexpectedly. Restart capture."));
            meter
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .finish(result);
            let _ = changed.try_send(());
        });
        match worker {
            Ok(handle) => self.worker = Some(handle),
            Err(_) => status.finish(Err("Could not start audio worker.")),
        }
        Ok(())
    }
}

#[derive(Default)]
struct Sessions {
    slots: [Slot; 2],
    closing: bool,
}

pub struct Capture {
    sessions: Mutex<Sessions>,
    changed: mpsc::SyncSender<()>,
    pending: Arc<Mutex<mpsc::Receiver<()>>>,
}

impl Default for Capture {
    fn default() -> Self {
        // A slow UI needs one wakeup, not a backlog of obsolete levels.
        let (changed, pending) = mpsc::sync_channel(1);
        Self {
            sessions: Mutex::default(),
            changed,
            pending: Arc::new(Mutex::new(pending)),
        }
    }
}

#[derive(Serialize)]
pub struct AudioEvent {
    source: Source,
    meter: Meter,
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
        let mut sessions = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        sessions.closing = true;
        let _ = self.changed.try_send(());
        for slot in &sessions.slots {
            slot.stop();
        }
        for slot in &mut sessions.slots {
            if let Some(worker) = slot.worker.take() {
                let _ = worker.join();
            }
        }
    }
}

#[tauri::command]
pub fn set_capture(
    state: tauri::State<'_, Capture>,
    source: Source,
    active: bool,
    input: Option<String>,
    output: Option<String>,
) -> Result<(), &'static str> {
    let mut sessions = state.sessions.lock().map_err(|_| "Controls unavailable")?;
    if sessions.closing {
        return Err("Window closing");
    }
    let slot = &mut sessions.slots[source as usize];
    if !active {
        slot.stop();
        let _ = state.changed.try_send(());
        return Ok(());
    }
    let selected = selection(source, input.as_deref(), output.as_deref())?;
    let key = selected.to_owned();
    slot.start(
        source,
        selected,
        state.changed.clone(),
        move |meter, changed| measure(source, &key, meter, changed),
    )
}

#[tauri::command]
pub async fn audio_status(
    state: tauri::State<'_, Capture>,
    wait: bool,
) -> Result<[AudioEvent; 2], &'static str> {
    if wait {
        let pending = Arc::clone(&state.pending);
        tauri::async_runtime::spawn_blocking(move || {
            if let Ok(rx) = pending.try_lock() {
                let _ = rx.recv_timeout(Duration::from_millis(500));
            }
        })
        .await
        .map_err(|_| "Audio updates unavailable")?;
    }
    let sessions = state.sessions.lock().map_err(|_| "Controls unavailable")?;
    sessions.snapshot()
}

impl Sessions {
    fn snapshot(&self) -> Result<[AudioEvent; 2], &'static str> {
        let read = |source: Source| {
            self.slots[source as usize]
                .meter
                .lock()
                .map(|m| AudioEvent {
                    source,
                    meter: m.clone(),
                })
                .map_err(|_| "Meter unavailable")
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

fn measure(
    source: Source,
    selected: &str,
    meter: &Mutex<Meter>,
    changed: &mpsc::SyncSender<()>,
) -> Result<(), &'static str> {
    if meter.lock().map_err(|_| "Meter unavailable")?.phase == Phase::Stopping {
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
    if meter.lock().map_err(|_| "Meter unavailable")?.phase == Phase::Stopping {
        return Ok(());
    }
    stream.play().map_err(stream_error)?;
    let started = Instant::now();
    let mut last_data = started;
    let mut last_access_check = last_data;
    loop {
        thread::park_timeout(Duration::from_millis(100));
        if last_access_check.elapsed() >= Duration::from_secs(1) {
            match source {
                Source::Mic => microphone::verify_access()?,
                Source::System => system::verify_route(&device, selected, rate, channels)?,
            }
            last_access_check = Instant::now();
        }
        let (count, level) = drain(&mut rx)?;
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
        let _ = changed.try_send(());
    }
    Ok(())
}

fn drain(rx: &mut rtrb::Consumer<f32>) -> Result<(usize, f32), &'static str> {
    let count = rx.slots();
    let chunk = rx.read_chunk(count).map_err(|_| "Audio queue error.")?;
    let (left, right) = chunk.as_slices();
    let level = peak(left).max(peak(right));
    chunk.commit_all();
    Ok((count, level))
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
    fn slow_reader_receives_latest_state_after_coalesced_worker_exits() {
        let capture = Capture::default();
        let mut sessions = capture.sessions.lock().unwrap();
        for _ in 0..3 {
            let slot = &mut sessions.slots[0];
            slot.start(Source::Mic, "mic", capture.changed.clone(), |_, _| {
                Err("lost")
            })
            .unwrap();
            slot.worker.take().unwrap().join().unwrap();
        }
        let pending = capture.pending.lock().unwrap();
        assert_eq!(pending.try_recv(), Ok(()));
        assert_eq!(pending.try_recv(), Err(mpsc::TryRecvError::Empty));
        let [mic, system] = sessions.snapshot().unwrap();
        assert_eq!(mic.meter.session, 3);
        assert_eq!(mic.meter.phase, Phase::Failed);
        assert_eq!(system.meter.session, 0);
    }

    #[test]
    fn output_failure_and_restart_leave_microphone_running() {
        let mut mic = Slot::default();
        let mut system = Slot::default();
        let (ready, signal) = std::sync::mpsc::sync_channel(1);
        let (changed, _pending) = mpsc::sync_channel(1);
        mic.start(Source::Mic, "mic", changed.clone(), move |meter, _| {
            meter.lock().unwrap().observe(0.4, false);
            ready.send(()).unwrap();
            while meter.lock().unwrap().phase != Phase::Stopping {
                thread::park_timeout(Duration::from_millis(100));
            }
            Ok(())
        })
        .unwrap();
        signal.recv_timeout(Duration::from_secs(2)).unwrap();
        system
            .start(Source::System, "one", changed.clone(), |_, _| {
                Err(system::DENIED)
            })
            .unwrap();
        system.worker.take().unwrap().join().unwrap();
        assert_eq!(system.meter.lock().unwrap().phase, Phase::Failed);
        system
            .start(Source::System, "two", changed, |_, _| Ok(()))
            .unwrap();
        system.worker.take().unwrap().join().unwrap();
        let output = system.meter.lock().unwrap();
        assert_eq!(output.output.as_deref(), Some("two"));
        assert!(output.input.is_none() && output.error.is_none());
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
    fn shutdown_stops_both_workers_and_waits_for_resource_release() {
        let capture = Capture::default();
        let (ready, signals) = std::sync::mpsc::sync_channel(2);
        {
            let mut sessions = capture.sessions.lock().unwrap();
            for (slot, source) in sessions.slots.iter_mut().zip([Source::Mic, Source::System]) {
                let ready = ready.clone();
                slot.start(source, "test", capture.changed.clone(), move |meter, _| {
                    meter.lock().unwrap().observe(0.25, false);
                    ready.send(()).unwrap();
                    thread::park_timeout(Duration::from_secs(2));
                    if meter.lock().unwrap().phase != Phase::Stopping {
                        return Err("Missing cancellation");
                    }
                    Ok(())
                })
                .unwrap();
                assert!(
                    slot.start(source, "test", capture.changed.clone(), |_, _| Ok(()))
                        .is_err()
                );
            }
        }
        for _ in 0..2 {
            signals.recv_timeout(Duration::from_secs(2)).unwrap();
        }
        capture.shutdown();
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
}
