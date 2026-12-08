import unittest
from caddy_structure import safe_snapshot


class SnapshotScreenTests(unittest.TestCase):
    def test_explicit_unrelated_site_and_path_wildcard(self):
        active = {'routes': [{'match': [{'host': ['old.example'], 'path': ['/api/*']}]}]}
        self.assertTrue(safe_snapshot('old.example {\n reverse_proxy 192.0.2.10:8080\n}', active, 'new.example'))

    def test_ambiguous_source_blocks(self):
        for source in ('*.example {}', 'import sites/*', ':443 {}',
                       'old.example {', 'old.example { reverse_proxy {$UPSTREAM} }',
                       'old.example { reverse_proxy 192.0.2.1:8080 }\nnew.example {}'):
            with self.subTest(source=source):
                self.assertFalse(safe_snapshot(source, {}, 'new.example'))

    def test_wildcard_active_host_blocks(self):
        self.assertFalse(safe_snapshot('old.example {}', {'host': ['*.example']}, 'new.example'))


if __name__ == '__main__':
    unittest.main()
