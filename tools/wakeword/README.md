# Training the "Hey Arem" wake word

How `public/models/openwakeword/hey_arem.onnx` was made, so it can be
retrained (for example with recordings of your own voice). It ran on a 4-core
CPU with no GPU in about 1.5 hours.

The model is an openWakeWord-style classifier: 16 frames of openWakeWord's
96-d speech embeddings (about 1.3 s of audio) go through a small fully
connected network (one 96-wide hidden block, LayerNorm, ReLU) to a score 0..1.
It runs on the same `melspectrogram.onnx` and `embedding_model.onnx` as every
openWakeWord model.

## Data

* **Positives:** 6,000 synthetic "hey arem" clips from the
  [piper-sample-generator](https://github.com/rhasspy/piper-sample-generator)
  LibriTTS-R generator, with random speaker mixes (800 speakers), speeds and
  styles. `pos.txt` lists the pronunciations, written as IPA so that both the
  Turkish "hey a-REM" and English-accented "hey AH-rem" are covered.
* **Near misses** (`adv.txt`): "hey İrem", "hey Kerem", "harem", "hey Adam",
  "hey Aaron", "hey Jarvis", ... in Turkish, English and Slovenian voices.
* **Other speech:** random Turkish, Slovenian and English word strings (from
  the [FrequencyWords](https://github.com/hermitdave/FrequencyWords) lists),
  and real people from Google's
  [Speech Commands v0.02](https://storage.googleapis.com/download.tensorflow.org/data/speech_commands_v0.02.tar.gz)
  (CC BY 4.0).
* **Noise:** Speech Commands' background recordings and
  [ESC-50](https://github.com/karolpiczak/ESC-50) environmental sounds.
* Augmentation: room impulse responses (bundled with piper-sample-generator),
  laptop-mic band limiting, 0-25 dB SNR noise, random levels.
* About 24 h of back-to-back negative audio, cut into every overlapping
  window, of which two rounds of the model's own false alarms were mined and
  weighted up (`mine.py`).

## Result

On held-out clips and 1.7 h of dense, non-stop words and noise
(`stream_eval.py`):

| threshold | "hey arem" caught | false wakes |
|---|---|---|
| 0.5 | 191 / 200 | 21 in 1.7 h |
| 0.7 (default) | 191 / 200 | 14 in 1.7 h |
| 0.9 | 190 / 200 | 9 in 1.7 h |

These are synthetic voices; a real room is usually quieter than that test,
but your own voice may score differently. Tune with `VITE_WAKE_THRESHOLD`.

## Steps

Scratch files go to `tools/wakeword/work/` (or `$WW`). Python 3.11, Linux/WSL.

```sh
cd tools/wakeword && mkdir -p work/dl && cd work
git clone https://github.com/rhasspy/piper-sample-generator psg
git clone https://github.com/dscripka/openWakeWord oww
uv venv -p 3.11 .venv && . .venv/bin/activate
uv pip install -e psg -e oww onnxruntime onnx scipy soundfile
curl -L -o psg/models/libritts.pt https://github.com/rhasspy/piper-sample-generator/releases/download/v2.0.0/en_US-libritts_r-medium.pt
# data: Speech Commands -> dl/sc, ESC-50 -> dl/esc, FrequencyWords tr/sl/en_50k.txt -> dl/
export PYTHONPATH=$PWD/psg MALLOC_ARENA_MAX=2   # keeps the generator from thrashing memory
cd ..
python gen.py pos.txt work/gen/pos 3000 11 1   # and seed 21; adv.txt -> work/gen/adv
# neg_tr/sl/en: lines "tr|random words" -> work/gen/neg_tr etc.
python feats.py pos 1; for k in adv tts sc noise; do python feats.py $k 7; done
for s in 1 2 3 4; do python feats.py stream $s 5400; done
python train.py 96
# mining: put more streams in work/feat/pool, then
python mine.py work/hey_arem_96.onnx && python train.py 96
python stream_eval.py work/hey_arem_96.onnx 0.5
```

The best improvement now would be real recordings: say "hey arem" 50-100
times into your laptop microphone in different rooms and add them to the
positives.
