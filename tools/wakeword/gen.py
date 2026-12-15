# usage: gen.py <phrases.txt (lines: lang|text or ph|phonemes)> <outdir> <n> <seed>
import os
W = os.environ.get('WW', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'work'))  # scratch dir
J = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..')  # repo root
import sys, json, random, wave, unicodedata, logging, numpy as np, torch
logging.disable(logging.CRITICAL)
from piper_sample_generator.__main__ import generate_audio, _PHONEMIZER, audio_float_to_int16
torch.set_num_threads(int(sys.argv[5]) if len(sys.argv)>5 else 4)
src, out, n, seed = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
import os; os.makedirs(out, exist_ok=True)
rnd = random.Random(seed); torch.manual_seed(seed)
M = W + '/psg/models/libritts.pt'
model = torch.load(M, weights_only=False).eval()
cfg = json.load(open(W + '/psg/models/en_US-libritts_r-medium.pt.json'))
idm = cfg['phoneme_id_map']
lines = [l.strip() for l in open(src, encoding='utf-8') if l.strip()]
def ids(line):
    lang, txt = line.split('|', 1)
    if lang == 'ph': ph = list(unicodedata.normalize('NFD', txt))
    else: ph = [p for s in _PHONEMIZER.phonemize(lang, txt) for p in s]
    r = list(idm['^']) + list(idm['_'])
    for p in ph:
        if p in idm: r += idm[p] + idm['_']
    return r + list(idm['$'])
B = 8; done = 0
torch._C._jit_set_profiling_executor(False); torch._C._jit_set_profiling_mode(False)
while done < n:
    b = min(B, n - done)
    seqs = [ids(rnd.choice(lines)) for _ in range(b)]
    L = max(map(len, seqs)); seqs = [s + [1]*(L-len(s)) for s in seqs]
    s1 = torch.LongTensor([rnd.randrange(800) for _ in range(b)]); s2 = torch.LongTensor([rnd.randrange(800) for _ in range(b)])
    with torch.no_grad():
        audio, ps = generate_audio(model, s1, s2, seqs, rnd.uniform(0.2,0.8), rnd.choice([0.5,0.667,0.8]), rnd.choice([0.6,0.8,1.0]), rnd.uniform(0.75,1.35), None)
    for i in range(b):
        last = int(ps[i].flatten().sum().item()); audio[i,0,last+1:] = 0
    a16 = audio_float_to_int16(audio.cpu().numpy())
    for i in range(b):
        d = np.trim_zeros(a16[i].flatten())
        with wave.open(f'{out}/{seed}_{done+i}.wav','wb') as w:
            w.setframerate(22050); w.setsampwidth(2); w.setnchannels(1); w.writeframes(d.tobytes())
    done += b
