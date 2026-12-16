use super::Source;
use sonora::{AudioProcessing, Config, StreamConfig, config::EchoCanceller};
use std::sync::{Arc, Mutex};

// Two 20 ms worker intervals give the output tap time to deliver the reference.
const LOOKAHEAD: usize = 4;
const ERROR: &str = "Echo cancellation unavailable. Restart capture.";

#[derive(Default)]
pub(super) struct Pair {
    rates: [u32; 2],
    processor: Option<AudioProcessing>,
}

pub(super) struct Stream {
    pair: Arc<Mutex<Pair>>,
    source: Source,
    frame: usize,
    pending: Vec<f32>,
    output: Vec<f32>,
}

impl Stream {
    pub fn attach(pair: Arc<Mutex<Pair>>, source: Source, rate: u32) -> Result<Self, &'static str> {
        let mut state = pair.lock().map_err(|_| ERROR)?;
        state.rates[source as usize] = rate;
        let [mic, system] = state.rates;
        if mic > 0 && system > 0 && mic.is_multiple_of(100) && system.is_multiple_of(100) {
            let mut tuning = sonora::config::EchoCanceller3Config::default();
            // Favor near-end speech during double talk over aggressive residual suppression.
            tuning.suppressor.dominant_nearend_detection.enr_threshold = 1.0;
            tuning.suppressor.nearend_tuning.mask_hf =
                tuning.suppressor.nearend_tuning.mask_lf.clone();
            state.processor = Some(
                AudioProcessing::builder()
                    .echo_canceller3_config(tuning)
                    .config(Config {
                        echo_canceller: Some(EchoCanceller::default()),
                        ..Default::default()
                    })
                    .capture_config(StreamConfig::new(mic, 1))
                    .render_config(StreamConfig::new(system, 1))
                    .build(),
            );
        }
        drop(state);
        Ok(Self {
            pair,
            source,
            frame: rate as usize / 100,
            pending: Vec::new(),
            output: Vec::new(),
        })
    }

    pub fn clear_pending(&mut self) {
        self.pending.clear();
    }

    // Runs on the capture worker, never in the CoreAudio callback.
    pub fn process<'a>(
        &'a mut self,
        samples: &'a [f32],
        width: usize,
    ) -> Result<(&'a [f32], usize), &'static str> {
        let mut state = self.pair.lock().map_err(|_| ERROR)?;
        let capture = matches!(self.source, Source::Mic);
        if state.processor.is_none() && (!capture || self.pending.is_empty()) {
            self.pending.clear();
            return Ok((samples, width));
        }
        self.pending.extend(
            samples
                .chunks_exact(width)
                .map(|frame| (frame.iter().sum::<f32>() / width as f32).clamp(-1.0, 1.0)),
        );
        let Some(apm) = &mut state.processor else {
            self.output.clear();
            std::mem::swap(&mut self.output, &mut self.pending);
            return Ok((&self.output, 1));
        };
        let frames = self.pending.len() / self.frame;
        let count = if capture {
            frames.saturating_sub(LOOKAHEAD)
        } else {
            frames
        };
        let consumed = count * self.frame;
        self.output.resize(consumed, 0.0);
        for (input, output) in self.pending[..consumed]
            .chunks_exact(self.frame)
            .zip(self.output.chunks_exact_mut(self.frame))
        {
            if capture {
                apm.set_stream_delay_ms((LOOKAHEAD * 10) as i32)
                    .map_err(|_| ERROR)?;
                apm.process_capture_f32(&[input], &mut [output])
                    .map_err(|_| ERROR)?;
            } else {
                apm.process_render_f32(&[input], &mut [output])
                    .map_err(|_| ERROR)?;
            }
        }
        self.pending.drain(..consumed);
        if capture {
            Ok((&self.output, 1))
        } else {
            Ok((samples, width))
        }
    }
}

impl Drop for Stream {
    fn drop(&mut self) {
        let mut state = self.pair.lock().unwrap_or_else(|e| e.into_inner());
        state.processor = None;
        state.rates[self.source as usize] = 0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clear_drops_microphone_lookahead_without_detaching_the_streams() {
        let pair = Arc::default();
        let _system = Stream::attach(Arc::clone(&pair), Source::System, 48000).unwrap();
        let mut mic = Stream::attach(pair, Source::Mic, 48000).unwrap();
        let old = [0.1; 480 * LOOKAHEAD];
        assert!(mic.process(&old, 1).unwrap().0.is_empty());
        mic.clear_pending();
        assert!(
            mic.process(&[0.0; 480 * LOOKAHEAD], 1)
                .unwrap()
                .0
                .is_empty()
        );
        assert_eq!(mic.process(&[0.0; 480], 1).unwrap().0.len(), 480);
    }

    #[test]
    fn stereo_reference_and_mic_keep_independent_rates_across_ring_wraps() {
        for (capture_rate, render_rate) in [(48000, 44100), (44100, 48000), (48000, 48000)] {
            let pair = Arc::default();
            let mut system =
                Stream::attach(Arc::clone(&pair), Source::System, render_rate).unwrap();
            let mut mic = Stream::attach(pair, Source::Mic, capture_rate).unwrap();
            let playback = vec![0.1; render_rate as usize / 50 * 2];
            let capture = vec![0.05; capture_rate as usize / 50];
            let mut sent = 0;
            for _ in 0..20 {
                for chunk in playback.chunks(512) {
                    assert_eq!(system.process(chunk, 2).unwrap(), (chunk, 2));
                }
                for chunk in capture.chunks(256) {
                    let (audio, width) = mic.process(chunk, 1).unwrap();
                    assert_eq!(width, 1);
                    assert!(audio.iter().all(|sample| sample.is_finite()));
                    sent += audio.len();
                }
            }
            assert_eq!(sent, 18 * capture.len());
        }
    }

    #[test]
    fn cancels_delayed_playback_and_preserves_double_talk() {
        let pair = Arc::default();
        let mut mic = Stream::attach(Arc::clone(&pair), Source::Mic, 16000).unwrap();
        assert_eq!(mic.process(&[0.25; 80], 1).unwrap().0, &[0.25; 80]);
        let mut system = Stream::attach(pair, Source::System, 16000).unwrap();
        let mut seed = 1u32;
        let mut noise = || {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            (seed as f32 / u32::MAX as f32 - 0.5) * 0.4
        };
        let mut delayed = [0.0; 320];
        let mut echo_energy = 0.0;
        let mut residual = 0.0;
        let mut mixed = 0.0;
        for tick in 0..350 {
            let render = std::array::from_fn::<_, 320, _>(|_| noise());
            let input = delayed.map(|x| x * 0.5 + if tick >= 250 { noise() } else { 0.0 });
            delayed = render;
            assert_eq!(system.process(&render, 1).unwrap().0, render);
            let clean = mic.process(&input, 1).unwrap().0;
            let energy = |samples: &[f32]| samples.iter().map(|v| v * v).sum::<f32>();
            if (150..250).contains(&tick) {
                echo_energy += energy(&input);
                residual += energy(clean);
            } else if tick >= 250 {
                mixed += energy(clean);
            }
        }
        assert!(
            residual < 0.25 * echo_energy,
            "residual: {}",
            residual / echo_energy
        );
        assert!(mixed > echo_energy, "double talk: {}", mixed / echo_energy);
        drop(system);
        assert_eq!(mic.process(&[0.5; 80], 1).unwrap().0.len(), 720);
        assert_eq!(mic.process(&[0.25; 80], 1).unwrap().0, &[0.25; 80]);
    }
}
