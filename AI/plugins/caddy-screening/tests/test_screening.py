import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'src'))
from caddy_structure import safe_snapshot


class ScreeningTests(unittest.TestCase):
    def test_simple_site_without_conflict(self):
        self.assertTrue(safe_snapshot('old.example { respond "ok" }', {}, 'new.example'))

    def test_rejects_existing_hostname(self):
        self.assertFalse(safe_snapshot('new.example { respond "ok" }', {}, 'new.example'))
        self.assertFalse(safe_snapshot('', {'host': ['new.example']}, 'new.example'))

    def test_rejects_import_and_wildcard_host(self):
        self.assertFalse(safe_snapshot('import sites/*', {}, 'new.example'))
        self.assertFalse(safe_snapshot('*.example { respond "ok" }', {}, 'new.example'))

    def test_dynamic_and_unbalanced_fail_closed(self):
        self.assertFalse(safe_snapshot('{$SITE} { respond "ok" }', {}, 'new.example'))
        self.assertFalse(safe_snapshot('old.example { respond "ok"', {}, 'new.example'))

    def test_active_wildcard_path_is_not_wildcard_hostname(self):
        self.assertTrue(safe_snapshot('', {'path': ['/api/*']}, 'new.example'))
        self.assertFalse(safe_snapshot('', {'host': ['*.example']}, 'new.example'))


if __name__ == '__main__':
    unittest.main()
