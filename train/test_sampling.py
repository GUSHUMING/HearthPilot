"""Regression tests for two-deck curricula without the optional extra encoder."""
import tempfile
from pathlib import Path
import torch
import ppo

assert ppo.sampling_metadata(False, None, 0) == {}
assert ppo.sampling_metadata(True, None, 0) == dict(extra=True, mix=None, mirror=0)
with tempfile.TemporaryDirectory() as folder:
    for share in (0.5, 1.0):
        path = Path(folder) / 'model.pt'
        ck = dict(names=['a'], obs=8, act=4, width=16, warrior=True,
                  **ppo.sampling_metadata(False, None, share))
        torch.save(dict(ck, net=ppo.built(ck).state_dict()), path)
        ppo.MIRROR, ppo.WARRIOR = 0.25, False
        ppo.load_network(path)
        assert ppo.MIRROR == 0.25 and not ppo.WARRIOR
        ppo.load(path)
        assert ppo.MIRROR == share and ppo.WARRIOR and not ppo.EXTRA
# A two-deck warrior opponent moves into a three-deck arena with --extra.
old = dict(names=[str(i) for i in range(25)], obs=237, timers=False,
           extra=False, stages=False, imbue=False, pile=False, warrior=True)
new = dict(old, names=old['names'] + ['added'], obs=242, extra=True)
src = ppo.state_sources(old, new)
assert src[-6:] == [None, 232, 233, 234, 235, 236]
assert [i for i in src if i is not None] == list(range(old['obs']))
print('sampling metadata ok')
