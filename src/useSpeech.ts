import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";

// Shared across views; seed from the WebView lifetime so reloads don't restart at one.
let lastSpeechId = Math.floor(performance.timeOrigin * 1000);

interface PlaybackCallbacks {
  onEnd: () => void;
  onError: (message: string) => void;
}

function startSpeechPlayback(
  text: string,
  callbacks: PlaybackCallbacks,
  preferNative = false,
): () => void {
  let stopped = false;
  let cancelCurrent: () => void = () => {};

  function finish() {
    if (stopped) return;
    stopped = true;
    callbacks.onEnd();
  }

  function nativeSpeech() {
    const requestId = ++lastSpeechId;
    cancelCurrent = () => {
      void invoke("stop_speech", { requestId }).catch(() => {
        callbacks.onError("No se pudo detener la voz.");
      });
    };
    void invoke("speak_english", { requestId, text })
      .catch((error) => {
        if (stopped) return;
        callbacks.onError(
          error === "No English voice"
            ? "Descarga una voz en Configuración → Voz en inglés."
            : "No se pudo reproducir. Prueba la voz en Configuración.",
        );
      })
      .finally(finish);
  }

  const synth = typeof window !== "undefined" ? window.speechSynthesis : undefined;
  const voices = synth?.getVoices().filter((v) => v.localService && /^en[-_]/i.test(v.lang));
  const voice = voices?.find((v) => /^(Samantha|Daniel)\b/.test(v.name)) ?? voices?.[0];
  if (preferNative || !voice || !synth) {
    nativeSpeech();
  } else {
    const speech = new SpeechSynthesisUtterance(text);
    speech.voice = voice;
    speech.lang = voice.lang;
    cancelCurrent = () => synth.cancel();
    speech.onend = finish;
    speech.onerror = ({ error }) => {
      if (stopped) return;
      if (error === "voice-unavailable" || error === "language-unavailable") {
        nativeSpeech();
        return;
      }
      stopped = true;
      if (error !== "canceled" && error !== "interrupted") {
        callbacks.onError("Se interrumpió la reproducción.");
      }
      callbacks.onEnd();
    };
    synth.speak(speech);
  }

  return () => {
    if (stopped) return;
    stopped = true;
    cancelCurrent();
  };
}

export function useSpeech(text: string) {
  const [playing, play] = useState(false);
  const [message, notify] = useState("");
  const active = useRef<(() => void) | null>(null);
  useEffect(
    () => () => {
      const stop = active.current;
      active.current = null;
      stop?.();
    },
    [],
  );

  function listen() {
    if (active.current) {
      const stop = active.current;
      active.current = null;
      stop();
      play(false);
      return;
    }
    notify("");
    play(true);
    const stop = startSpeechPlayback(text, {
      onEnd: () => {
        if (active.current !== stop) return;
        active.current = null;
        play(false);
      },
      onError: (msg) => {
        if (active.current === stop) notify(msg);
      },
    });
    active.current = stop;
  }
  return { playing, listen, message, notify };
}

export function useVoicePlayer() {
  const [playingText, setPlayingText] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const active = useRef<(() => void) | null>(null);

  const stop = useRef(() => {
    const cancel = active.current;
    active.current = null;
    cancel?.();
    setPlayingText(null);
  }).current;

  useEffect(() => () => stop(), [stop]);

  const play = useRef((text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    stop();
    setMessage("");
    setPlayingText(trimmed);
    // Prefer native macOS speech so async auto-play after network awaits is not blocked by WKWebView.
    const cancel = startSpeechPlayback(
      trimmed,
      {
        onEnd: () => {
          if (active.current !== cancel) return;
          active.current = null;
          setPlayingText(null);
        },
        onError: (msg) => {
          if (active.current === cancel) setMessage(msg);
        },
      },
      true,
    );
    active.current = cancel;
  }).current;

  return { playingText, play, stop, message, setMessage };
}
