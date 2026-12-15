# openWakeWord models

Used by `src/lib/wakeword.ts` to hear the wake phrase offline, in the browser.
`hey_arem.onnx` listens for "Hey Arem" and is the default. It was trained for
this repo; how, and how to retrain it, is in `tools/wakeword/README.md`.

`hey_arem.onnx` (sha256
`3ecc3c2430b3cb0b6fd44c59e7616654e3cb4f0772eed122e568b4e7342f5b13`) was
trained here on synthetic speech, Speech Commands (CC BY 4.0) and ESC-50.

The other three files were downloaded unchanged from the
[openWakeWord v0.5.1 release](https://github.com/dscripka/openWakeWord/releases/tag/v0.5.1).

| File | sha256 | Licence |
|---|---|---|
| `melspectrogram.onnx` | `ba2b0e0f8b7b875369a2c89cb13360ff53bac436f2895cced9f479fa65eb176f` | Apache 2.0 (from Google's `speech_embedding`) |
| `embedding_model.onnx` | `70d164290c1d095d1d4ee149bc5e00543250a7316b59f31d056cff7bd3075c1f` | Apache 2.0 (from Google's `speech_embedding`) |
| `hey_jarvis_v0.1.onnx` | `94a13cfe60075b132f6a472e7e462e8123ee70861bc3fb58434a73712ee0d2cb` | CC BY-NC-SA 4.0 — David Scripka / openWakeWord |

The `hey_jarvis` model is for non-commercial use. To use your own phrase, train
a model with openWakeWord and drop the `.onnx` here in its place.

## Another wake phrase

1. Open openWakeWord's training notebook in Google Colab — the one linked from
   Home Assistant's "Create your own wake word" guide
   (https://www.home-assistant.io/voice_control/create_wake_word). It needs only
   a Google account and runs on Colab's free GPU in about an hour.
2. Type the phrase as it should sound. Two-word phrases ("hey arem") wake far
   more reliably and falsely far less often than a single short name.
   If the synthetic voice mispronounces it, spell it phonetically
   (for example "hey ah rem").
3. Download the resulting `.onnx`, copy it into this folder, and set
   `VITE_WAKE_MODEL=<file name>.onnx` in `.env.local`; restart `npm start`.

The melspectrogram and embedding models stay the same for every phrase.
