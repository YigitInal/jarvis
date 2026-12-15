# Stream test with openwakeword's own runtime: hits on held-out "hey arem" clips
# and false wakes on ~1 h of other audio (speech commands test words, TTS, ESC-50).
import os
W = os.environ.get('WW', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'work'))  # scratch dir
J = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..')  # repo root
import sys, glob, random, numpy as np
model_path, thr = sys.argv[1], float(sys.argv[2]); sys.argv = sys.argv[:1]
import feats as F
from openwakeword.model import Model

R = random.Random(5)
M = J + '/public/models/openwakeword/'
def run(stream):
    m = Model(wakeword_models=[model_path], inference_framework='onnx', melspec_model_path=M+'melspectrogram.onnx', embedding_model_path=M+'embedding_model.onnx')
    key = list(m.models.keys())[0]; scores = []
    for i in range(0, len(stream) - 1280, 1280): scores.append(m.predict(stream[i:i+1280])[key])
    return np.array(scores)
def events(sc, thr):  # count rising edges with 1 s refractory
    n, last = 0, -99
    for i, s in enumerate(sc):
        if s >= thr and i - last > 12: n += 1; last = i
    return n
def norm(a, db): return a / (np.abs(a).max() + 1e-9) * 10 ** (db / 20)
pos = sorted(glob.glob(W + '/gen/pos/*.wav'), key=lambda p: int(p.split('_')[-1][:-4]))[:200]
sc_test = [W + '/dl/sc/' + l.strip() for l in open(W + '/dl/sc/testing_list.txt')]
R.shuffle(sc_test)
fill = sc_test[:2500] + glob.glob(W + '/gen/neg_*/*.wav')[:600] + sorted(glob.glob(W + '/dl/esc/audio/*.wav'))[-300:]
R.shuffle(fill)
neg = np.concatenate([np.r_[norm(F.load(p), R.uniform(-30, -3)), np.zeros(R.randrange(1600, 8000), 'float32')] for p in fill])
noise = F.background
# positives: each clip between 2 s of noise, at mixed levels
seg = []
for p in pos:
    c = F.colour(F.load(p)); seg += [np.zeros(16000, 'float32'), norm(c, R.uniform(-20, -3)), np.zeros(16000, 'float32')]
ps = np.concatenate(seg); ps = ps + norm(np.resize(F.background(), len(ps)), -40)
to16 = lambda x: (np.clip(x, -1, 1) * 32767).astype(np.int16)
s_neg, s_pos = run(to16(neg)), run(to16(ps))
hours = len(neg) / 16000 / 3600
# each positive sits in its own 2 s + clip + 2 s segment: hit = segment max over thr
bounds = np.cumsum([0] + [len(x) for x in seg])[::3] // 1280
hit = lambda t: sum(s_pos[a:b].max() >= t for a, b in zip(bounds[:-1], bounds[1:]))
for t in [0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]:
    print(f'thr {t}: recall {hit(t)}/{len(pos)}  false wakes {events(s_neg, t)} in {hours:.2f} h')
