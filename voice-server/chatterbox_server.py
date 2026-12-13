"""
AREM's own voice, on this computer: a small HTTP server around Chatterbox
Multilingual (Resemble AI, open source, speaks Turkish).

Chatterbox copies a voice from one short recording (10-20 seconds of clean
speech). The recording is analysed once at start-up, then every sentence the
bridge sends to POST /tts comes back as a WAV in that voice.

    python voice-server/chatterbox_server.py --voice ses.wav

Endpoints, on 127.0.0.1 only:
    GET  /health  -> {"ok": true, "device": "cuda", "language": "tr"}
    POST /tts     {"text": "..."} -> audio/wav

The bridge talks to this when JARVIS_TTS=chatterbox. See voice-server/README.md.
"""

import argparse
import io
import json
import os
import sys
import threading
import time
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MAX_BODY = 64 * 1024
MAX_TEXT = 600


def parse_args(argv=None):
    p = argparse.ArgumentParser(description="Chatterbox voice server for AREM")
    p.add_argument("--voice", default=os.environ.get("AREM_VOICE_SAMPLE"),
                   help="WAV/MP3 recording of the voice to copy (10-20 s, clean)")
    p.add_argument("--language", default=os.environ.get("AREM_VOICE_LANG", "tr"),
                   help="language code, default tr")
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=int(os.environ.get("AREM_VOICE_PORT", "8790")))
    p.add_argument("--device", default=None, help="cuda or cpu (default: cuda if available)")
    p.add_argument("--exaggeration", type=float, default=0.5,
                   help="expressiveness, 0.25-1.0 (default 0.5)")
    p.add_argument("--cfg-weight", type=float, default=0.5,
                   help="pacing; lower is slower and calmer (default 0.5)")
    p.add_argument("--temperature", type=float, default=0.8)
    return p.parse_args(argv)


def to_wav_bytes(samples, sample_rate):
    """float32 mono samples in -1..1 -> 16-bit PCM WAV bytes."""
    import numpy as np

    pcm = (np.clip(samples, -1.0, 1.0) * 32767.0).astype("<i2")
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(int(sample_rate))
        w.writeframes(pcm.tobytes())
    return buf.getvalue()


class Voice:
    """The model plus the analysed reference voice. One GPU, one sentence at a
    time: the lock keeps two requests from fighting over VRAM."""

    def __init__(self, args):
        import torch
        from chatterbox.mtl_tts import ChatterboxMultilingualTTS

        device = args.device or ("cuda" if torch.cuda.is_available() else "cpu")
        if device == "cpu":
            print("[voice] UYARI: ekran kartı (CUDA) bulunamadı, işlemci ile çok yavaş olacak.",
                  file=sys.stderr)
        if device == "cuda":
            print(f"[voice] ekran kartı: {torch.cuda.get_device_name(0)}")
        print(f"[voice] model yükleniyor ({device}) - ilk seferde birkaç GB indirilir...")
        self.model = ChatterboxMultilingualTTS.from_pretrained(device=device)
        self.device = device
        self.language = args.language
        self.opts = dict(exaggeration=args.exaggeration, cfg_weight=args.cfg_weight,
                         temperature=args.temperature)
        if args.voice:
            if not os.path.isfile(args.voice):
                sys.exit(f"[voice] ses kaydı bulunamadı: {args.voice}")
            print(f"[voice] ses kaydı inceleniyor: {args.voice}")
            self.model.prepare_conditionals(args.voice, exaggeration=args.exaggeration)
        else:
            print("[voice] --voice verilmedi, Chatterbox'ın varsayılan sesi kullanılacak.")
        self.lock = threading.Lock()
        # The first generation on a GPU is several times slower than the rest
        # (CUDA start-up, kernel selection). Pay that here, not on AREM's first
        # sentence.
        print("[voice] ısınıyor...")
        t0 = time.time()
        self.speak("Merhaba.")
        print(f"[voice] ısınma {time.time() - t0:.1f} sn")

    def speak(self, text):
        with self.lock:
            wav = self.model.generate(text, language_id=self.language, **self.opts)
        samples = wav.squeeze(0).detach().cpu().numpy()
        return to_wav_bytes(samples, self.model.sr), len(samples) / self.model.sr


def make_handler(voice):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt, *a):  # quiet: one line per sentence below
            pass

        def _send(self, code, body, ctype="application/json"):
            self.send_response(code)
            self.send_header("content-type", ctype)
            self.send_header("content-length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            if self.path == "/health":
                body = json.dumps({"ok": True, "device": voice.device,
                                   "language": voice.language}).encode()
                return self._send(200, body)
            self._send(404, b'{"error":"not found"}')

        def do_POST(self):
            if self.path != "/tts":
                return self._send(404, b'{"error":"not found"}')
            length = int(self.headers.get("content-length") or 0)
            if length <= 0 or length > MAX_BODY:
                return self._send(400, b'{"error":"bad length"}')
            try:
                text = json.loads(self.rfile.read(length)).get("text", "")
            except Exception:
                return self._send(400, b'{"error":"bad json"}')
            text = str(text).strip()[:MAX_TEXT]
            if not text:
                return self._send(400, b'{"error":"no text"}')
            t0 = time.time()
            try:
                audio, seconds = voice.speak(text)
            except Exception as e:  # keep serving; the bridge falls back
                print(f"[voice] hata: {e}", file=sys.stderr)
                return self._send(500, json.dumps({"error": str(e)}).encode())
            took = time.time() - t0
            # Under 1.0x the line is made faster than it is spoken, so the next
            # one is always ready in time; over 1.0x there are gaps.
            print(f"[voice] {took:.1f} sn üretim / {seconds:.1f} sn ses "
                  f"({took / max(seconds, 0.1):.1f}x)  {text[:50]}")
            self._send(200, audio, "audio/wav")

    return Handler


def main(argv=None):
    args = parse_args(argv)
    voice = Voice(args)
    server = ThreadingHTTPServer((args.host, args.port), make_handler(voice))
    print(f"[voice] hazır: http://{args.host}:{args.port}  (dil: {args.language})")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
