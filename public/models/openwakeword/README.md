# openWakeWord models

Used by `src/lib/wakeword.ts` to hear "Hey Jarvis" offline, in the browser.

Downloaded unchanged from the
[openWakeWord v0.5.1 release](https://github.com/dscripka/openWakeWord/releases/tag/v0.5.1).

| File | sha256 | Licence |
|---|---|---|
| `melspectrogram.onnx` | `ba2b0e0f8b7b875369a2c89cb13360ff53bac436f2895cced9f479fa65eb176f` | Apache 2.0 (from Google's `speech_embedding`) |
| `embedding_model.onnx` | `70d164290c1d095d1d4ee149bc5e00543250a7316b59f31d056cff7bd3075c1f` | Apache 2.0 (from Google's `speech_embedding`) |
| `hey_jarvis_v0.1.onnx` | `94a13cfe60075b132f6a472e7e462e8123ee70861bc3fb58434a73712ee0d2cb` | CC BY-NC-SA 4.0 — David Scripka / openWakeWord |

The `hey_jarvis` model is for non-commercial use. To use your own phrase, train
a model with openWakeWord and drop the `.onnx` here in its place.
