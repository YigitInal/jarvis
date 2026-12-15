import os
W = os.environ.get('WW', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'work'))  # scratch dir
J = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..')  # repo root
import numpy as np, torch, torch.nn as nn, sys
torch.manual_seed(0); rng = np.random.default_rng(0)
D = W + '/feat/'
L = lambda n: np.load(D + n + '.npy').astype('float32')
pos_tr, pos_va = L('pos_train'), L('pos_val')
import glob, os
negs = {n: L('neg_' + n) for n in ['adv', 'tts', 'sc', 'noise']}
negs['hard'] = L('neg_hard')
negs['stream'] = np.concatenate([L(os.path.basename(f)[:-4]) for f in sorted(glob.glob(D + 'neg_stream*.npy'))])
def split(x):
    i = rng.permutation(len(x)); k = len(x) // 10; return x[i[k:]], x[i[:k]]
ntr, nva = {}, {}
for n, x in negs.items(): ntr[n], nva[n] = split(x)
neg_tr = np.concatenate(list(ntr.values()))
w_neg = np.concatenate([np.full(len(v), {'adv': 3.0, 'tts': 1.0, 'sc': 1.0, 'noise': 1.0, 'stream': 0.7, 'hard': 4.0}[k]) for k, v in ntr.items()])
X = torch.tensor(np.concatenate([pos_tr, neg_tr])); Y = torch.tensor(np.r_[np.ones(len(pos_tr)), np.zeros(len(neg_tr))], dtype=torch.float32)
W = torch.tensor(np.r_[np.ones(len(pos_tr)), w_neg], dtype=torch.float32)
print('pos', len(pos_tr), 'neg', len(neg_tr), {k: len(v) for k, v in ntr.items()})
DIM = int(sys.argv[1]) if len(sys.argv) > 1 else 64
class Block(nn.Module):
    def __init__(s, d): super().__init__(); s.l = nn.Linear(d, d); s.n = nn.LayerNorm(d); s.r = nn.ReLU()
    def forward(s, x): return s.r(s.n(s.l(x)))
class Net(nn.Module):
    def __init__(s, d):
        super().__init__(); s.f = nn.Flatten(); s.l1 = nn.Linear(16 * 96, d); s.n1 = nn.LayerNorm(d); s.r = nn.ReLU()
        s.b = Block(d); s.out = nn.Linear(d, 1); s.drop = nn.Dropout(0.3)
    def forward(s, x):
        x = s.r(s.n1(s.l1(s.f(x)))); x = s.b(s.drop(x)); return torch.sigmoid(s.out(x))
net = Net(DIM); opt = torch.optim.AdamW(net.parameters(), 1e-3, weight_decay=1e-2)
# sample balanced: 1/3 positive, 2/3 negative
p_idx = np.arange(len(pos_tr)); n_idx = np.arange(len(pos_tr), len(X))
nw = w_neg / w_neg.sum()
def ev():
    net.eval()
    with torch.no_grad():
        r = {'recall': (net(torch.tensor(pos_va)).squeeze(1) > 0.5).float().mean().item()}
        for k, v in nva.items(): r['fp_' + k] = (net(torch.tensor(v)).squeeze(1) > 0.5).float().mean().item()
    net.train(); return r
STEPS = 16000
sched = torch.optim.lr_scheduler.OneCycleLR(opt, 1e-3, total_steps=STEPS)
for step in range(STEPS):
    bi = np.r_[rng.choice(p_idx, 171), rng.choice(n_idx, 341, p=nw)]
    xb, yb = X[bi], Y[bi]
    xb = xb + torch.randn_like(xb) * 0.05 * xb.std()
    p = net(xb).squeeze(1).clamp(1e-6, 1 - 1e-6)
    neg_pen = 1.0 + 4.0 * step / STEPS  # tighten false positives as training goes on
    loss = -(yb * torch.log(p) + neg_pen * (1 - yb) * torch.log(1 - p)).mean()
    opt.zero_grad(); loss.backward(); opt.step(); sched.step()
    if step % 2000 == 0 or step == STEPS - 1: print(step, round(loss.item(), 4), ev(), flush=True)
net.eval()
torch.save(net.state_dict(), f'{W}/net{DIM}.pt')
torch.onnx.export(net, torch.zeros(1, 16, 96), f'{W}/hey_arem_{DIM}.onnx', input_names=['x'], output_names=['score'],
                  dynamic_axes={'x': {0: 'batch'}, 'score': {0: 'batch'}}, opset_version=13, dynamo=False)
print('saved')
