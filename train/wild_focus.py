"""Fine-tune E427; demonstrations first, then independent clipped PPO on frozen opponent matches.

python train/wild_focus.py DATA_DIR OUTPUT_DIR [--epochs 12]
"""
import argparse
import json
from pathlib import Path

import numpy as np
import torch
from torch.nn import functional as F
import ppo
import export
from boar_clone import dataset


def fit(folder, out, args):
    device = ppo.DEVICE = torch.device(args.device)
    meta, batch = dataset(folder, device)
    key = meta['key']
    rollout = meta['policies'] is not None
    source = Path(meta['policies'] or 'runtime/wild-upgrade/e427/models')
    ck = torch.load(source / (key + '.pt'), weights_only=True, map_location='cpu')
    assert ck['deck'] == key and bool(ck.get('focus')) == rollout
    if rollout:
        assert ck['sim'] == meta['sim']
    net = ppo.Net(meta['obs'], meta['act'], ck['width'])
    with torch.no_grad():
        for k, x in net.state_dict().items():
            old = ck['net'][k]
            if old.shape == x.shape:
                x.copy_(old)
            else:
                assert k in ('body.0.weight', 'step.0.weight') and not rollout
                x.zero_()
                x[:, :old.size(1)].copy_(old)
        if not rollout:
            # Preserve action ordering while softening saturated E427 logits.
            net.score[2].weight.mul_(.1 if key.endswith('boar') else .45)
    net.to(device)
    epochs = args.epochs or (3 if rollout else 14)
    lr = args.lr or (.00014 if rollout else .0015)
    opt = torch.optim.AdamW(net.parameters(), lr=lr)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, epochs, eta_min=lr*.12)
    rng = np.random.default_rng(args.seed)
    print(key, meta, flush=True)
    if rollout:
        # Keep the behavior-policy baseline fixed across all passes.
        adv = []
        with torch.no_grad():
            for idx in np.array_split(np.arange(meta['rows']), 32):
                obs, acts, mask, target, probs, outcome = batch(idx)
                logits, value = net(obs, acts, mask)
                actual = logits.softmax(1).gather(1, target[:, None]).flatten()
                torch.testing.assert_close(actual, probs, atol=1e-5, rtol=1e-5)
                adv.append(outcome - value.clamp(-1, 1))
        adv = torch.cat(adv)
        adv = (adv - adv.mean()) / (adv.std()+1e-6)
    for epoch in range(epochs):
        order = rng.permutation(meta['rows'])
        good = torch.zeros((), device=device)
        for j in range(0, len(order), 384):
            idx = order[j:j+384]
            obs, acts, mask, target, weight, outcome = batch(idx)
            logits, value = net(obs, acts, mask)
            ce = F.cross_entropy(logits, target, reduction='none')
            if rollout:
                ratio = torch.exp(-ce) / weight.clamp_min(1e-12)
                gains = adv[idx]
                policy = -torch.minimum(gains * ratio, gains * ratio.clamp(.8, 1.2)).mean()
            else:
                policy = (ce * weight * (1 + .30*outcome)).mean()
            entropy = -(logits.softmax(1)*logits.log_softmax(1)).sum(1).mean()
            loss = policy + (.22 if rollout else .10)*F.mse_loss(value, outcome) - .012*entropy
            opt.zero_grad(set_to_none=True)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(net.parameters(), 1., error_if_nonfinite=True)
            opt.step()
            good += (logits.argmax(1) == target).sum()
        sched.step()
    print(key, 'agreement', good.item()/len(order), flush=True)
    ck.update(obs=meta['obs'], act=meta['act'], sim=meta['sim'], net=net.cpu().state_dict(),
              focus=True, focus_runs=[*ck.get('focus_runs', []), dict(meta, epochs=epochs, lr=lr, seed=args.seed)])
    ck['decks'] = [key] + [d for d in ck['decks'] if d != key]
    pt = out / (key+'.pt')
    torch.save(ck, pt)
    ppo.DEVICE = torch.device('cpu')
    export.main(pt, out / (key+'.json'))
    obs, acts, mask, *_ = batch(np.linspace(0, meta['rows']-1, 20, dtype=int))
    with torch.no_grad():
        logits, values = net(obs, acts, mask)
    checks = [dict(obs=o.tolist(), acts=a[m].tolist(), logits=l[m.cpu()].tolist(), value=v.item())
              for o,a,m,l,v in zip(obs,acts,mask,logits,values)]
    (out / (key+'.checks.json')).write_text(json.dumps(checks, allow_nan=False))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('data', type=Path)
    parser.add_argument('out', type=Path)
    parser.add_argument('--epochs', type=int)
    parser.add_argument('--lr', type=float)
    parser.add_argument('--device', default='cuda')
    parser.add_argument('--seed', type=int, default=428)
    args = parser.parse_args()
    args.out.mkdir(parents=True)
    torch.manual_seed(args.seed)
    torch.set_num_threads(1)
    for folder in sorted(args.data.glob('wild427-*')):
        fit(folder, args.out, args)


if __name__ == '__main__':
    main()
