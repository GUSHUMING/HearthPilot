"""Regression tests for PPO tactical rewards and the worker protocol."""
import types
import unittest
from unittest.mock import patch

import ppo


MISSED = dict(lethal=True, missed=True, selfLoss=False)
SELF_LOSS = dict(lethal=False, missed=False, selfLoss=True)
CONVERTED = dict(lethal=True, missed=False, selfLoss=False)


class TacticalPenaltyTest(unittest.TestCase):
    def test_charges_once_for_overlap_and_caps_each_seat(self):
        events = [None, MISSED, {**SELF_LOSS, 'missed': True}, MISSED, CONVERTED]
        self.assertEqual(ppo.tactical_rewards(events, 0.15), [0, -0.15, -0.3, 0, 0])

    def test_reward_follows_acting_seat_into_gae(self):
        events = [
            {'seat': 1, 'decision': 'self-loss', 'tactics': MISSED},
            {'seat': 0, 'tactics': SELF_LOSS, 'ended': {'winner': 0, 'turns': 2}},
        ]
        self.assertEqual(self.play(events, 0)[0], {'wrong': (1., 1.), 'self-loss': (-1., -1.)})
        rows, counts = self.play(events)
        self.assertEqual(rows, {'wrong': (0.85, 0.85), 'self-loss': (-1.3, -1.3)})
        self.assertEqual(counts, dict(lethal=1, missed=1, selfLoss=1))
        rows, counts = self.play(events, frozen=(1, 0))
        self.assertEqual(rows, {'wrong': (0.85, 0.85)})
        self.assertEqual(counts, dict(lethal=1, missed=1, selfLoss=0))

    def test_miss_is_charged_to_last_decision_with_a_witness(self):
        rows, _ = self.play([
            {'seat': 0, 'decision': 'pass'},
            {'seat': 1, 'decision': 'reply', 'tactics': {**MISSED, 'missedAgo': 1}},
            {'seat': 0, 'ended': {'winner': 'draw', 'turns': 2}},
        ], lam=0.0)
        self.assertEqual(rows, {'wrong': (-0.15, -0.15), 'pass': (0.0, 0.0), 'reply': (0.0, 0.0)})

    def test_detailed_resource_and_survival_limits_cannot_consume_lethal_budget(self):
        def event(kind):
            return dict(lethal=False, missed=False, selfLoss=False, details=[dict(kind=kind, ago=0)])
        kinds = ['armorMiss'] * 20 + ['freeHitMiss'] * 4 + ['exposed'] * 3
        paid = ppo.detailed_rewards([event(k) for k in kinds] + [MISSED, SELF_LOSS, MISSED], 0.12)
        self.assertEqual(paid[:3], [-0.006, -0.006, 0])
        self.assertAlmostEqual(sum(paid[:-3]), -0.09)
        self.assertEqual(paid[-3:], [-0.12, -0.24, 0])
        self.assertAlmostEqual(sum(ppo.detailed_rewards([event('stabilized')] * 8 +
            [event('setupGain')] * 6 + [event('converted')], 0.12)), 0.06)
        self.assertEqual(ppo.detailed_rewards([{**event('armorMiss'), **MISSED, 'selfLoss': True}], 0.12), [-0.24])

    def test_specialists_have_bounded_credit_and_do_not_change_the_v2_recipe(self):
        profile = ppo.reward_profile(True)
        self.assertEqual(profile['version'], 3)
        def pay(kinds):
            events = [dict(lethal=False, missed=False, selfLoss=False, details=[dict(kind=k, ago=0)]) for k in kinds]
            return ppo.detailed_rewards(events, 0.12, profile=profile)
        self.assertEqual(pay(['comboProgress', 'comboProgress', 'comboOnline', 'converted']), [0.012, 0, 0.024, 0.03])
        self.assertEqual(pay(['clearGain'] * 3), [0.0144, 0.0144, 0])
        self.assertEqual(pay(['fatigueWaste'] * 3), [-0.018, -0.018, 0])
        self.assertAlmostEqual(sum(pay(['burnGain', 'cleanTrade'] * 4)), 0.036)
        self.assertNotIn('comboProgress', ppo.reward_profile(False)['points'])

    def test_turn_credit_reaches_earlier_action_before_redeal(self):
        coin = dict(lethal=False, missed=False, selfLoss=False, details=[dict(kind='coinWaste', ago=1)])
        rows, counts = self.play([
            {'seat': 0, 'decision': 'pass'},
            {'seat': 1, 'decision': 'finish', 'tactics': coin},
            {'seat': 0, 'ended': {'winner': 1, 'turns': 2}, 'tactics': {
                **CONVERTED, 'details': [dict(kind='converted', ago=0)]}},
        ], 0.12, lam=0., detailed=True)
        self.assertEqual(rows, {'wrong': (-0.018, -0.018), 'pass': (-1., -1.), 'finish': (1.03, 1.03)})
        self.assertEqual(counts, dict(lethal=1, missed=0, selfLoss=0))
        with self.assertRaises(ValueError):
            ppo.detailed_rewards([coin], 0.12)
        with self.assertRaises(ValueError):
            ppo.detailed_rewards([MISSED, coin], 0.12)

    def test_detailed_penalty_skips_frozen_seat_and_credits_last_lethal(self):
        rows, counts = self.play([
            {'seat': 0, 'decision': 'pass'},
            {'seat': 1, 'decision': 'reply', 'tactics': {**MISSED, 'missedAgo': 1}},
            {'seat': 0, 'ended': {'winner': 'draw', 'turns': 2}, 'tactics': SELF_LOSS},
        ], 0.12, lam=0., frozen=(1, 0), detailed=True)
        self.assertEqual(rows, {'wrong': (-0.12, -0.12), 'pass': (0., 0.)})
        self.assertEqual(counts, dict(lethal=1, missed=1, selfLoss=0))

    @staticmethod
    def play(events, reward_scale=0.15, frozen=None, lam=1.0, detailed=False):
        arena = types.SimpleNamespace(envs=[{'seat': 0, 'decision': 'wrong'}])
        responses = iter(events)

        def step(_):
            arena.envs = [next(responses)]
            return arena.envs

        arena.step = step
        state = {'live': [([], [])], 'rivals': [frozen]}
        args = types.SimpleNamespace(batch=1, tactical_penalty=reward_scale, detailed_rewards=detailed, gamma=1.0, lam=lam, rival=0)
        with patch.object(ppo, 'tensors', side_effect=lambda envs: ([envs[0]['decision']], [[None]])), \
                patch.object(ppo, 'choose', return_value=([0], [0.0], [0.0])):
            rows, _, _ = ppo.collect(types.SimpleNamespace(oracle=0), arena, [None] if frozen else [], state, args)
        return {r[0]: (r[4], r[5]) for r in rows}, state['tactics']

    def test_pool_keeps_terminal_action_event_when_it_deals_next_game(self):
        pool = ppo.Pool.__new__(ppo.Pool)
        pool.parts, pool.at, pool.next = [None, None], [0, 1, 2], 100
        pool.each = unittest.mock.Mock(side_effect=[
            {0: {'envs': [{'seat': 1, 'tactics': SELF_LOSS, 'ended': {'winner': 1}}]},
             1: {'envs': [{'seat': 1, 'tactics': MISSED}]}},
            {0: {'envs': [{'seat': 0}]}},
        ])
        self.assertEqual(pool.step([0, 0]), [
            {'seat': 0, 'tactics': SELF_LOSS, 'ended': {'winner': 1}},
            {'seat': 1, 'tactics': MISSED},
        ])


if __name__ == '__main__':
    unittest.main()
