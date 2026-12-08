import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'src'))
from V2.wake import contains_wakeword, trim_to_wakeword
from V2.intent_schema import normalize_intent, is_actionable


class WakeTests(unittest.TestCase):
    def test_match_and_earliest_alias(self):
        self.assertTrue(contains_wakeword('Hallo Computer!', ['computer']))
        self.assertEqual(trim_to_wakeword('Start computer danach assistent', ['assistent', 'computer']), 'computer danach assistent')

    def test_absence_and_substring_behavior(self):
        self.assertFalse(contains_wakeword('hallo', ['computer']))
        self.assertEqual(trim_to_wakeword(' Hallo ', ['computer']), 'hallo')
        self.assertTrue(contains_wakeword('supercomputer', ['computer']))


class IntentTests(unittest.TestCase):
    def test_action_and_clamping(self):
        intent = normalize_intent({'cmd': 'light_on', 'confidence': 2, 'target': {}}, raw='', node_id=1, room_hint='kueche')
        self.assertTrue(is_actionable(intent))
        self.assertEqual(intent.target['room'], 'kueche')
        self.assertEqual(intent.confidence, 1.0)

    def test_invalid_falls_back(self):
        intent = normalize_intent({'cmd': 'invalid', 'target': {'room': 'invalid'}, 'params': [], 'confidence': 'bad'}, raw='', node_id=1, room_hint='unknown')
        self.assertEqual(intent.cmd, 'unknown')
        self.assertEqual(intent.target['room'], 'unknown')
        self.assertEqual(intent.params, {})
        self.assertEqual(intent.confidence, 0.3)
        self.assertFalse(is_actionable(intent))


if __name__ == '__main__':
    unittest.main()
