import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";

// Shared across views; seed from the WebView lifetime so reloads don't restart at one.
let lastSpeechId = Math.floor(performance.timeOrigin * 1000);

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
    const synth = window.speechSynthesis;
    const voices = synth?.getVoices().filter((v) => v.localService && /^en[-_]/i.test(v.lang));
    const voice = voices?.find((v) => /^(Samantha|Daniel)\b/.test(v.name)) ?? voices?.[0];
    function nativeSpeech() {
      const requestId = ++lastSpeechId;
      const stop = () =>
        void invoke("stop_speech", { requestId }).catch(() => notify("No se pudo detener la voz."));
      active.current = stop;
      void invoke("speak_english", { requestId, text })
        .catch((error) => {
          if (active.current === stop)
            notify(
              error === "No English voice"
                ? "Descarga una voz en Configuración → Voz en inglés."
                : "No se pudo reproducir. Prueba la voz en Configuración.",
            );
        })
        .finally(() => {
          if (active.current !== stop) return;
          active.current = null;
          play(false);
        });
    }
    if (!voice) return nativeSpeech();
    const speech = new SpeechSynthesisUtterance(text);
    speech.voice = voice;
    speech.lang = voice.lang;
    const stop = () => synth.cancel();
    active.current = stop;
    speech.onend = () => {
      if (active.current !== stop) return;
      active.current = null;
      play(false);
    };
    speech.onerror = ({ error }) => {
      if (active.current !== stop) return;
      if (error === "voice-unavailable" || error === "language-unavailable") return nativeSpeech();
      active.current = null;
      play(false);
      if (error !== "canceled" && error !== "interrupted")
        notify("Se interrumpió la reproducción.");
    };
    synth.speak(speech);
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
    const synth = typeof window !== "undefined" ? window.speechSynthesis : undefined;
    const voices = synth?.getVoices().filter((v) => v.localService && /^en[-_]/i.test(v.lang));
    const voice = voices?.find((v) => /^(Samantha|Daniel)\b/.test(v.name)) ?? voices?.[0];
    function nativeSpeech() {
      const requestId = ++lastSpeechId;
      const cancel = () =>
        void invoke("stop_speech", { requestId }).catch(() =>
          setMessage("No se pudo detener la voz."),
        );
      active.current = cancel;
      void invoke("speak_english", { requestId, text: trimmed })
        .catch((error) => {
          if (active.current === cancel) {
            setMessage(
              error === "No English voice"
                ? "Descarga una voz en Configuración → Voz en inglés."
                : "No se pudo reproducir. Prueba la voz en Configuración.",
            );
          }
        })
        .finally(() => {
          if (active.current !== cancel) return;
          active.current = null;
          setPlayingText(null);
        });
    }
    if (!voice || !synth) return nativeSpeech();
    const speech = new SpeechSynthesisUtterance(trimmed);
    speech.voice = voice;
    speech.lang = voice.lang;
    const cancel = () => synth.cancel();
    active.current = cancel;
    speech.onend = () => {
      if (active.current !== cancel) return;
      active.current = null;
      setPlayingText(null);
    };
    speech.onerror = ({ error }) => {
      if (active.current !== cancel) return;
      if (error === "voice-unavailable" || error === "language-unavailable") return nativeSpeech();
      active.current = null;
      setPlayingText(null);
      if (error !== "canceled" && error !== "interrupted") {
        setMessage("Se interrumpió la reproducción.");
      }
    };
    synth.speak(speech);
  }).current;

  return { playingText, play, stop, message, setMessage };
}
