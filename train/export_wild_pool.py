"""Split joint Wild PPO runs into self-contained checkpoints and JS policies.

python train/export_wild_pool.py OUTPUT RUN_DIR [RUN_DIR ...]  (chronological order)
"""
import csv
import json
import sys
from collections import Counter, defaultdict
from hashlib import sha256
from pathlib import Path

import torch

import export
import ppo


def main(out, runs):
    torch.set_num_threads(1)
    totals = defaultdict(Counter)
    history = []
    for run in runs:
        ck = torch.load(run / 'policy.pt', weights_only=True, map_location='cpu')
        with (run / 'log.csv').open() as stream:
            rows = list(csv.DictReader(stream))
        main_key, *others = ck['decks']
        assert set(others) == set(ck['opp']) == set(ck['opponent_run'])
        assert int(rows[-1]['iter']) == ck['iters']
        if history:
            assert set(ck['decks']) == set(totals)
            assert history[-1]['end'] + 1 == int(rows[0]['iter'])
        games = sum(int(r['games']) for r in rows)
        decisions = sum(int(r['decisions']) for r in rows)
        opp = sum(int(r['opp_decisions']) for r in rows)
        assert opp == sum(stat['decisions'] for stat in ck['opponent_run'].values())
        totals[main_key].update(games=games, decisions=decisions, updates=len(rows))
        for key, stat in ck['opponent_run'].items():
            totals[key].update({k: stat[k] for k in ('games', 'decisions', 'updates')})
        history.append(dict(learner=main_key, sim=ck['sim'], start=int(rows[0]['iter']),
                            end=ck['iters'], games=games, decisions=decisions+opp))
    models, checks = out / 'models', out / 'checks'
    for path in (models, checks):
        path.mkdir(exist_ok=True, parents=True)
    print(history, flush=True)
    policies = ck.pop('opp')
    policies[main_key] = ck.pop('net')
    ck.pop('opponent_run')
    ppo.NAMES = ck['names']
    for key, net in policies.items():
        assert all(torch.isfinite(t).all() for t in net.values())
        assert totals[key]['updates'] > 0 and totals[key]['decisions'] > 0
        width = net['body.0.weight'].shape[0]
        pt, js = models / (key+'.pt'), models / (key+'.json')
        torch.save(dict(ck, net=net, width=width, deck=key), pt)
        export.main(str(pt), str(js), str(checks / (key+'.json')))
        doc = json.loads(js.read_text())
        doc.update(deck=key, decks=[key]+[d for d in ck['decks'] if d != key])
        js.write_text(json.dumps(doc))
        totals[key].update(width=width)
        totals[key]['sha256'] = sha256(js.read_bytes()).hexdigest()
        print(key, totals[key], flush=True)
    (out / 'training.json').write_text(json.dumps(dict(history=history, models=totals), indent=2))


if __name__ == '__main__':
    main(Path(sys.argv[1]), list(map(Path, sys.argv[2:])))
