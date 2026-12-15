# Build openWakeWord training features: 2 s windows -> (16, 96) embeddings.
import os
W = os.environ.get('WW', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'work'))  # scratch dir
J = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..')  # repo root
import sys, glob, random, numpy as np, soundfile as sf
from scipy.signal import fftconvolve, resample_poly, butter, sosfilt
from openwakeword.utils import AudioFeatures
R = random.Random(int(sys.argv[2]) if len(sys.argv) > 2 else 0)
NP = np.random.default_rng(R.randrange(1 << 30))
SR, WIN = 16000, 32000
M = J + '/public/models/openwakeword/'
F = AudioFeatures(melspec_model_path=M+'melspectrogram.onnx', embedding_model_path=M+'embedding_model.onnx', inference_framework='onnx', ncpu=1)

def load(p):
    a, sr = sf.read(p, dtype='float32', always_2d=True); a = a[:, 0]
    if sr != SR:
        from math import gcd; g = gcd(sr, SR); a = resample_poly(a, SR // g, sr // g).astype('float32')
    return a

def lst(pattern, n=None):
    fs = sorted(glob.glob(pattern)); R.shuffle(fs); return fs[:n] if n else fs

RIRS = [load(p) for p in glob.glob(W + '/psg/piper_sample_generator/impulses/*.wav')]
RIRS = [r / (np.abs(r).max() + 1e-9) for r in RIRS]
BG = [load(p) for p in lst(W + '/dl/sc/_background_noise_/*.wav')]
BG += [load(p) for p in lst(W + '/dl/esc/audio/*.wav', 600)]

def rms(x): return np.sqrt(np.mean(x ** 2) + 1e-12)

def background():
    k = R.random()
    if k < 0.15: return NP.normal(0, 1, WIN).astype('float32') * 10 ** R.uniform(-4.5, -2.5)
    b = R.choice(BG)
    if len(b) < WIN: b = np.tile(b, WIN // len(b) + 1)
    s = R.randrange(len(b) - WIN + 1); b = b[s:s + WIN].copy()
    return b / (np.abs(b).max() + 1e-9)

def colour(x):
    if R.random() < 0.5:  # laptop mic: band-limit
        lo, hi = R.uniform(60, 300), R.uniform(3400, 7900)
        x = sosfilt(butter(2, [lo, hi], 'bandpass', fs=SR, output='sos'), x).astype('float32')
    if R.random() < 0.5:
        r = R.choice(RIRS); x = fftconvolve(x, r)[:len(x)].astype('float32')
    return x

def place(clip, end_jitter=(0.0, 0.25), at_end=True):
    """Put clip into a 2 s window with background noise."""
    clip = colour(clip)
    clip = clip / (np.abs(clip).max() + 1e-9)
    w = np.zeros(WIN, 'float32')
    if len(clip) > WIN: clip = clip[-WIN:] if at_end else clip[:WIN]
    if at_end:
        end = WIN - int(R.uniform(*end_jitter) * SR); start = max(0, end - len(clip))
        w[start:end] = clip[len(clip) - (end - start):]
    else:
        start = R.randrange(0, WIN - len(clip) + 1); w[start:start + len(clip)] = clip
    if R.random() < 0.85:
        snr = R.uniform(0, 25); b = background()
        w = w + b * (rms(clip) / rms(b)) / 10 ** (snr / 20)
    w = w / (np.abs(w).max() + 1e-9) * 10 ** R.uniform(-1.6, -0.05)
    return (w * 32767).astype(np.int16)

def embed(windows):
    out = []
    for i in range(0, len(windows), 256):
        out.append(F.embed_clips(np.stack(windows[i:i + 256]), batch_size=256))
    return np.concatenate(out).astype('float16')

if __name__ == '__main__':
    kind, = sys.argv[1:2]
    if kind == 'pos':  # positives, end-aligned, 2 augmentations each
        fs = sorted(glob.glob(W + '/gen/pos/*.wav'), key=lambda p: int(p.split('_')[-1][:-4]))
        nval = len(fs) // 10
        for name, part in [('pos_val', fs[:nval]), ('pos_train', fs[nval:])]:
            ws = [place(load(p)) for p in part for _ in range(1 if name == 'pos_val' else 3)]
            np.save(f'{W}/feat/{name}.npy', embed(ws)); print(name, len(ws))
    elif kind in ('adv', 'tts'):
        groups = {'adv': W + '/gen/adv/*.wav', 'tts': W + '/gen/neg_*/*.wav'}
        for g, pat in [(kind, groups[kind])]:
            fs = lst(pat)
            ws = [place(load(p), (0, 0.6)) for p in fs for _ in range(2)]
            ws += [place(load(p), at_end=False) for p in fs if len(load(p)) < WIN]
            np.save(f'{W}/feat/neg_{g}.npy', embed(ws)); print(g, len(ws))
    elif kind == 'sc':
        fs = [p for p in lst(W + '/dl/sc/*/*.wav') if '_background_' not in p][:15000]
        ws = [place(load(p), (0, 0.5)) for p in fs]
        np.save(W + '/feat/neg_sc.npy', embed(ws)); print('sc', len(ws))
    elif kind == 'noise':
        ws = []
        for p in lst(W + '/dl/esc/audio/*.wav'):
            a = load(p); a = a / (np.abs(a).max() + 1e-9)
            for s in range(0, len(a) - WIN + 1, 16000):
                ws.append((a[s:s + WIN] * 10 ** R.uniform(-1.6, -0.05) * 32767).astype(np.int16))
        ws += [(background() * 10 ** R.uniform(-2.5, -0.05) * 32767).astype(np.int16) for _ in range(5000)]
        np.save(W + '/feat/neg_noise.npy', embed(ws)); print('noise', len(ws))

def stream_windows(seconds, stride=2, seed=0):
    """Long runs of back-to-back negative audio, cut into every overlapping
    16-embedding window — what the detector really sees between wakes."""
    r = random.Random(seed)
    test = set(l.strip() for l in open(W + '/dl/sc/testing_list.txt'))
    sc = [p for p in glob.glob(W + '/dl/sc/*/*.wav') if '_background_' not in p and '/'.join(p.split('/')[-2:]) not in test]
    tts = glob.glob(W + '/gen/neg_*/*.wav'); adv = glob.glob(W + '/gen/adv/*.wav')
    esc = sorted(glob.glob(W + '/dl/esc/audio/*.wav'))[:1700]
    out = []
    for chunk in range(int(seconds // 120)):
        parts, n = [], 0
        style = r.random()
        while n < 120 * SR:
            k = r.random()
            if k < 0.5: p = r.choice(sc)
            elif k < 0.75: p = r.choice(tts)
            elif k < 0.9: p = r.choice(adv)
            else: p = r.choice(esc)
            a = colour(load(p)); a = a / (np.abs(a).max() + 1e-9) * 10 ** (r.uniform(-30, -2) / 20)
            gap = np.zeros(int(r.uniform(0.02, 0.6 if style < 0.7 else 2.0) * SR), 'float32')
            parts += [a, gap]; n += len(a) + len(gap)
        s = np.concatenate(parts)
        if r.random() < 0.8:
            b = np.resize(background(), len(s)); s = s + b * 10 ** (r.uniform(-50, -20) / 20)
        s = (np.clip(s, -1, 1) * 32767).astype(np.int16)
        e = F._get_embeddings(s)
        idx = np.arange(0, len(e) - 16, stride)
        out.append(np.stack([e[i:i + 16] for i in idx]).astype('float16'))
    return np.concatenate(out)

if __name__ == '__main__' and sys.argv[1] == 'stream':
    x = stream_windows(float(sys.argv[3]), seed=int(sys.argv[2]))
    np.save(f'{W}/feat/neg_stream{sys.argv[2]}.npy', x); print('stream', x.shape)
