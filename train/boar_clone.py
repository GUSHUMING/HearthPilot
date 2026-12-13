"""Behavior cloning on frozen, legal Boarlock demonstrations; save a normal PPO-compatible MLP.

node train/boar-clone.mjs train OUT 1800 7710000
python train/boar_clone.py OUT
node train/boar-clone.mjs eval OUT/export.json 200 9910000
"""
import argparse
import json
from pathlib import Path

import numpy as np
import torch
from torch.nn import functional as F
import ppo
import export


def dataset(out, device):
    meta = json.loads((out / 'train.json').read_text(encoding='utf8'))
    data = np.fromfile(out / 'train.f32', dtype='<f4')
    if not np.isfinite(data).all():
        raise ValueError('nonfinite demonstrations')
    at, starts, counts = 0, [], []
    for _ in range(meta['rows']):
        n, target = map(int, data[at:at + 2])
        if not 0 <= target < n or n < 2:
            raise ValueError('invalid legal action')
        starts.append(at)
        counts.append(n)
        at += 4 + meta['obs'] + meta['act'] * n
    if at != len(data):
        raise ValueError('incorrect record length')
    origin = torch.tensor(starts, device=device)
    raw = torch.from_numpy(data).to(device)
    obs = raw[origin[:, None] + 4 + torch.arange(meta['obs'], device=device)]
    target = raw[origin+1].long()
    weights, value = raw[origin+2], raw[origin+3]
    # Pad to each batch's longest legal list. All padding is masked out.
    cols = torch.arange(meta['act'], device=device)
    counts = np.array(counts)
    sizes = torch.tensor(counts, device=device)

    def batch(idx):
        slots = torch.arange(counts[idx].max(), device=device)
        idx = torch.as_tensor(idx, device=device)
        mask = slots[None, :] < sizes[idx, None]
        offset = origin[idx, None] + 4 + meta['obs'] + slots * meta['act']
        acts = raw[offset.masked_fill(~mask, 0)[:, :, None] + cols]
        return obs[idx], acts, mask, target[idx], weights[idx], value[idx]

    return meta, batch


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('out', type=Path)
    parser.add_argument('--device', default='cuda')
    parser.add_argument('--seed', type=int, default=817)
    parser.add_argument('--width', type=int, default=192)
    parser.add_argument('--epochs', type=int, default=32)
    args = parser.parse_args()
    ppo.DEVICE = device = torch.device(args.device)
    torch.manual_seed(args.seed)
    rng = np.random.default_rng(args.seed)
    meta, batch = dataset(args.out, device)
    net = ppo.Net(meta['obs'], meta['act'], args.width).to(device)
    opt = torch.optim.AdamW(net.parameters(), lr=.003)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, args.epochs, eta_min=.00025)
    print(meta['sim'], meta['rows'], meta['obs'], meta['act'], device)
    for epoch in range(1, args.epochs+1):
        order = rng.permutation(meta['rows'])
        good = torch.zeros((), device=device)
        for j in range(0, len(order), 512):
            obs, acts, mask, target, weights, outcome = batch(order[j:j+512])
            logits, value = net(obs, acts, mask)
            policy = F.cross_entropy(logits, target, reduction='none')
            loss = (policy*weights).mean() + .03*F.mse_loss(value, outcome)
            opt.zero_grad(set_to_none=True)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(net.parameters(), 1., error_if_nonfinite=True)
            opt.step()
            good += (logits.argmax(1) == target).sum()
        sched.step()
        print(epoch, 'train agreement', round(good.item()/len(order), 5), flush=True)
    ck = {**meta, 'width': args.width, 'iters': args.epochs, 'clone_seed': args.seed,
          'method': 'boar-probe-imitation', 'net': net.cpu().state_dict()}
    torch.save(ck, args.out / 'policy.pt')
    ppo.DEVICE = torch.device('cpu')
    export.main(args.out / 'policy.pt', args.out / 'export.json')


if __name__ == '__main__':
    main()
