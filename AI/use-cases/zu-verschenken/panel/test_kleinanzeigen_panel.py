import os, json, sys, subprocess, tempfile, unittest
from pathlib import Path
from datetime import datetime, timezone

SCRIPT = Path(__file__).with_name('kleinanzeigen_panel.py')
class PanelTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(); self.root = Path(self.tmp.name); self.env = dict(os.environ, KLEINANZEIGEN_PANEL_DATA=str(self.root/'data'))
    def tearDown(self): self.tmp.cleanup()
    def run_sync(self, ids, ok=True):
        now=datetime.now(timezone.utc).isoformat(); entries=[dict(id=str(i),title='item '+str(i),price='free',location='Example town',usefulness='test',url=f'https://www.kleinanzeigen.de/s-anzeige/a/{i}-1-2',checked_at=now,detail_verified=True) for i in ids]
        import uuid
        src=self.root/('input'+uuid.uuid4().hex+'.json'); src.write_text(json.dumps(dict(filters_verified=ok,source_ok=ok,checked_at=now,scope='test',listings=entries)))
        return subprocess.run([sys.executable,str(SCRIPT),'sync',str(src)],env=self.env,capture_output=True,text=True)
    def snapshot(self): return json.loads((self.root/'data/listings.json').read_text())
    def test_failure_and_ratings_are_preserved(self):
        self.assertEqual(self.run_sync([1]).returncode,0)
        ratings=self.root/'data/ratings/1.json'; ratings.write_text('{"id":"1","rating":0}')
        before=(self.root/'data/listings.json').read_bytes()
        self.assertNotEqual(self.run_sync([2],False).returncode,0)
        self.assertEqual(before,(self.root/'data/listings.json').read_bytes())
        self.assertEqual(self.run_sync([2]).returncode,0); self.assertEqual(json.loads(ratings.read_text())['rating'],0)
    def test_concurrent_writers_keep_both(self):
        import concurrent.futures
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            results=list(pool.map(self.run_sync, [[1],[2]]))
        self.assertTrue(all(r.returncode == 0 for r in results)); self.assertEqual({x['id'] for x in self.snapshot()['listings']},{'1','2'})
    def test_retain_disappeared_and_reappear(self):
        self.assertEqual(self.run_sync([1]).returncode,0); first=self.snapshot()['listings'][0]['first_discovered_at']
        self.assertEqual(self.run_sync([2]).returncode,0); rows={x['id']:x for x in self.snapshot()['listings']}; self.assertEqual(set(rows),{'1','2'}); self.assertFalse(rows['1']['current_in_snapshot']); self.assertTrue(rows['2']['current_in_snapshot'])
        self.assertEqual(self.run_sync([1]).returncode,0); rows={x['id']:x for x in self.snapshot()['listings']}; self.assertEqual(rows['1']['first_discovered_at'],first); self.assertTrue(rows['1']['current_in_snapshot']); self.assertFalse(rows['2']['current_in_snapshot'])
if __name__=='__main__': unittest.main()
