import os
W = os.environ.get('WW', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'work'))  # scratch dir
J = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..')  # repo root
import sys, glob, numpy as np, onnxruntime as ort
s = ort.InferenceSession(sys.argv[1]); out = []
for f in sorted(glob.glob(W + '/feat/pool/*.npy')):
    x = np.load(f).astype('float32'); sc = np.concatenate([s.run(None, {'x': x[i:i+4096]})[0][:, 0] for i in range(0, len(x), 4096)])
    out.append(x[sc > 0.05]); print(f, len(x), (sc > 0.05).sum(), (sc > 0.5).sum())
np.save(W + '/feat/neg_hard.npy', np.concatenate(out).astype('float16'))
