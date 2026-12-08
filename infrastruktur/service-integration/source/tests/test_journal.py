import json
import tempfile
import unittest
from pathlib import Path


class JournalTests(unittest.TestCase):
    def test_nonstring_run_id_is_reported_as_invalid_journal(self):
        from journal import Journal, JournalError
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'journal.json'
            path.write_text(json.dumps({'run_id': 123, 'operation': 'dns', 'state': 'failed'}))
            with self.assertRaises(JournalError), Journal(path):
                pass

    def test_operation_is_durable_and_contains_only_identifiers_and_state(self):
        from journal import Journal
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'journal.json'
            with Journal(path) as journal:
                journal.start('create_project')
                data = json.loads(path.read_text())
                self.assertEqual(data['operation'], 'create_project')
                self.assertEqual(data['state'], 'in_progress')
                self.assertTrue(data['run_id'])
                journal.finish('succeeded')
            self.assertEqual(json.loads(path.read_text())['state'], 'succeeded')

    def test_failed_operation_requires_manual_reconciliation(self):
        from journal import Journal, JournalError
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'journal.json'
            with Journal(path) as journal:
                journal.start('caddy')
                journal.finish('failed')
            with self.assertRaises(JournalError):
                with Journal(path):
                    pass

    def test_interrupted_operation_blocks_next_run(self):
        from journal import Journal, JournalError
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'journal.json'
            with Journal(path) as journal:
                journal.start('dns')
            with self.assertRaises(JournalError):
                with Journal(path):
                    pass

    def test_failed_operation_cannot_be_overwritten_inside_same_lock(self):
        from journal import Journal, JournalError
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'journal.json'
            with Journal(path) as journal:
                journal.start('dns')
                journal.finish('failed')
                with self.assertRaises(JournalError):
                    journal.start('caddy')
            self.assertEqual(json.loads(path.read_text())['state'], 'failed')

    def test_corrupt_journal_blocks(self):
        from journal import Journal, JournalError
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'journal.json'
            path.write_text('{broken')
            with self.assertRaises(JournalError):
                with Journal(path):
                    pass

    def test_lock_blocks_other_process(self):
        import subprocess
        import sys
        from journal import Journal
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'journal.json'
            code = 'from journal import Journal; import sys; j=Journal(sys.argv[1]); j.__enter__()'
            with Journal(path):
                result = subprocess.run([sys.executable, '-c', code, str(path)], capture_output=True)
                self.assertNotEqual(result.returncode, 0)
            self.assertEqual(subprocess.run([sys.executable, '-c', code, str(path)], capture_output=True).returncode, 0)

    def test_arbitrary_operation_rejected_without_writing(self):
        from journal import Journal
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'journal.json'
            with Journal(path) as journal:
                with self.assertRaises(ValueError):
                    journal.start('password=secret')
            self.assertFalse(path.exists())

    def test_reentry_does_not_release_existing_lock(self):
        import subprocess
        import sys
        from journal import Journal, JournalError
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'journal.json'
            journal = Journal(path)
            with journal:
                with self.assertRaises(JournalError):
                    journal.__enter__()
                code = 'from journal import Journal; import sys; Journal(sys.argv[1]).__enter__()'
                self.assertNotEqual(subprocess.run([sys.executable, '-c', code, str(path)], capture_output=True).returncode, 0)

if __name__ == '__main__':
    unittest.main()
