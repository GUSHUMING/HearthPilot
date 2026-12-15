"""Continue only the six aggressive policies from E427 (R-226).

python train/continue_wild_pool.py runtime/wild-upgrade/e427 NEW_DIR wild427-pirate
python train/export_wild_pool.py NEW_BUNDLE NEW_DIR
node scripts/check-wild-pool.mjs NEW_BUNDLE 40
"""
import argparse
import json
from pathlib import Path
import subprocess
import sys

# All --opp entries also receive gradient updates. Keep this list explicit so a
# later change to the leaderboard cannot silently add another training target.
AGGRO = ('warlock-discard', 'wild427-shadow', 'wild427-neophyte',
         'wild427-ghosts', 'wild427-pirate', 'wild427-razorscale')
ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('bundle', type=Path)
    parser.add_argument('run', type=Path)
    parser.add_argument('learner', choices=AGGRO)
    parser.add_argument('--seed', type=int, default=4282)
    parser.add_argument('--iters', type=int, default=32)
    parser.add_argument('--device', default='cuda')
    parser.add_argument('--dry-run', action='store_true')
    args = parser.parse_args()
    bundle, run = args.bundle.resolve(), args.run.resolve()
    if args.iters < 1:
        parser.error('select a positive number of iterations')
    if run.exists():
        parser.error('use a new run directory')
    meta = json.loads((bundle / 'training.json').read_text(encoding='utf8'))['models']
    files = {key: bundle / 'models' / (key + '.pt') for key in AGGRO}
    for key, file in files.items():
        if key not in meta or not file.is_file():
            parser.error(f'missing policy for {key}')
    others = [k for k in AGGRO if k != args.learner]
    command = [sys.executable, '-u', 'train/ppo.py', '--decks', args.learner, *others,
               '--width', str(meta[args.learner]['width']), '--resume', str(files[args.learner]), '--resume-vocab',
               '--opp', *(f'{k}={files[k]}' for k in others), '--opp-fresh', '--mirror', '0.2',
               '--opp-temp', '0.9', '--opp-eps', '0.03', '--opp-lr', '0.00008', '--opp-refresh', '2',
               '--opp-pool', '0', '--swap', '--rival', '0', '--iters', str(args.iters),
               '--keep-every', str(args.iters), '--batch', '2048', '--minibatch', '256', '--envs', '96',
               '--workers', '4', '--seed', str(args.seed), '--lr', '0.00019', '--device', args.device,
               '--eval-games', '8', '--eval-every', '512', '--out', str(run)]
    if args.dry_run:
        print(subprocess.list2cmdline(command))
    else:
        subprocess.run(command, cwd=ROOT, check=True)


if __name__ == '__main__':
    main()
