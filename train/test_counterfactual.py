"""Counterfactual teacher provenance and sparse holdout checks."""
import json
import tempfile
import unittest
from pathlib import Path

from ppo import Teacher, teacher_rate


class CounterfactualTest(unittest.TestCase):
    def test_checks_every_row_against_original_vocabulary(self):
        meta = dict(profile='warrior-pirate', sim='sim-a', names=['A', 'B'])
        row = dict(kind='counterfactual', game=1, n=1, obs=[1], acts=[[0], [1]],
                   legal=['0', '1'], pick=0, v5pick=1, sig=True, **meta)
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'teacher.jsonl'
            def load(**changes):
                path.write_text(json.dumps(row) + '\n' + json.dumps(dict(row, **changes)), encoding='utf8')
                return Teacher(path, 1, 1, **meta)
            self.assertEqual(load(game=5).train, [0])
            self.assertEqual(teacher_rate(load().takes(None, [], 'pick')), 'n/a')
            for change in (dict(names=['B', 'A']), dict(profile='warrior-control'), dict(sim='different')):
                with self.assertRaisesRegex(SystemExit, 'wrong learner'):
                    load(**change)
            row['game'] = 5
            with self.assertRaisesRegex(SystemExit, 'holdout'):
                load()


if __name__ == '__main__':
    unittest.main()
