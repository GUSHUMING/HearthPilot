"""R-226. Inspect the real continuation commands without starting a training job."""
import contextlib
import io
import json
from pathlib import Path
import sys
import tempfile
from unittest.mock import patch

import continue_wild_pool as pool

allowed = {'warlock-discard', 'wild427-shadow', 'wild427-neophyte', 'wild427-ghosts',
           'wild427-pirate', 'wild427-razorscale'}
archived = {'wild427-libram', 'wild427-miracle', 'wild427-guidance', 'wild427-boar', 'wild427-igneous'}

with tempfile.TemporaryDirectory() as tmp:
    bundle = Path(tmp)
    files = bundle / 'models'
    files.mkdir()
    # Both the complete E427 bundle and a subsequent aggro-only bundle must work.
    for keys in [allowed, allowed | archived]:
        (bundle / 'training.json').write_text(json.dumps({'models': {k: {'width': 256} for k in keys}}))
        for k in keys:
            (files / (k+'.pt')).touch()
        for k in allowed | archived:
            argv = ['continue_wild_pool.py', tmp, str(bundle / 'out'), k]
            with patch.object(sys, 'argv', argv), patch.object(pool.subprocess, 'run') as launch:
                if k in archived:
                    with contextlib.redirect_stderr(io.StringIO()):
                        try:
                            pool.main()
                        except SystemExit as error:
                            assert error.code == 2
                        else:
                            raise AssertionError(k)
                    launch.assert_not_called()
                    continue
                pool.main()
                launch.assert_called_once()
                cmd = launch.call_args.args[0]
                decks = cmd[cmd.index('--decks')+1:cmd.index('--width')]
                assert len(decks) == 6 and set(decks) == allowed and decks[0] == k
                assert '--resume-vocab' in cmd
                entries = cmd[cmd.index('--opp')+1:cmd.index('--opp-fresh')]
                assert {x.split('=', 1)[0] for x in entries} == allowed - {k}
                assert all(Path(x.split('=', 1)[1]).stem == x.split('=', 1)[0] for x in entries)
                assert Path(cmd[cmd.index('--resume')+1]).stem == k
print('aggro-only continuation ok')
