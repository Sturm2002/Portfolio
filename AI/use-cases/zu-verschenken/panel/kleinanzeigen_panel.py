"""Bridge between the desktop plugin data folder and the existing scout job.

sync publishes a separately supplied, individually checked observation and never
changes last-good state; feedback prints explicit user ratings, including zero.
"""
import argparse
import json
import os
from pathlib import Path
import tempfile

# Explicit opt-in prevents accidental reads or writes to a real installation.
ROOT = Path(os.environ['KLEINANZEIGEN_PANEL_DATA'])


def feedback():
    result = []
    for path in sorted((ROOT / 'ratings').glob('*.json')):
        try:
            item = json.loads(path.read_text(encoding='utf-8'))
            score = item.get('rating')
            if path.stem.isdecimal() and item.get('id') == path.stem and type(score) is int and 0 <= score <= 5:
                result.append(item)
        except (OSError, ValueError, TypeError):
            continue
    print(json.dumps(result, ensure_ascii=False, indent=2))


def atomic_json(path, value):
    fd, name = tempfile.mkstemp(prefix=path.name + '-', suffix='.tmp', dir=path.parent)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as out:
            json.dump(value, out, ensure_ascii=False, indent=2)
            out.flush()
            os.fsync(out.fileno())
        os.replace(name, path)
    finally:
        if os.path.exists(name): os.unlink(name)


from contextlib import contextmanager

@contextmanager
def sync_lock():
    # OS locks are released on process exit, even after a crash.
    path = ROOT / '.sync.lock'
    with path.open('a+b') as f:
        if os.name == 'nt':
            import msvcrt, time
            f.seek(0, os.SEEK_END)
            if f.tell() == 0:
                f.write(b'0'); f.flush()
            while True:
                try:
                    f.seek(0); msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
                    break
                except OSError:
                    time.sleep(0.1)
        else:
            import fcntl
            fcntl.flock(f, fcntl.LOCK_EX)
        try:
            yield
        finally:
            if os.name == 'nt':
                f.seek(0); msvcrt.locking(f.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(f, fcntl.LOCK_UN)


def sync(source):
    from datetime import datetime, timedelta, timezone
    import re
    from urllib.parse import urlsplit
    data = json.loads(Path(source).read_text(encoding='utf-8'))
    if not isinstance(data, dict) or data.get('filters_verified') is not True or data.get('source_ok') is not True:
        raise ValueError('Quelle oder Filter nicht verifiziert')
    def checked(value):
        dt = datetime.fromisoformat(value.replace('Z', '+00:00'))
        now = datetime.now(timezone.utc)
        if dt.tzinfo is None or dt > now + timedelta(minutes=2) or dt < now - timedelta(hours=3):
            raise ValueError('Ungültiger oder veralteter Prüfzeitpunkt')
        return dt
    overall = checked(data['checked_at'])
    entries = data['listings']
    if not isinstance(entries, list) or not isinstance(data.get('scope'), str) or not data['scope'].strip():
        raise ValueError('Prüfumfang oder Trefferliste fehlt')
    seen = set()
    for x in entries:
        if not isinstance(x, dict): raise ValueError('Ungültiger Treffer')
        ident = x.get('id')
        if not isinstance(ident, str) or not re.fullmatch(r'[0-9]+', ident) or ident in seen:
            raise ValueError('Ungültige oder doppelte ID')
        seen.add(ident)
        if any(not isinstance(x.get(k), str) or not x[k].strip() for k in ('title', 'price', 'location', 'usefulness', 'url')):
            raise ValueError('Pflichtfeld fehlt')
        u = urlsplit(x['url'])
        if u.scheme != 'https' or u.netloc != 'www.kleinanzeigen.de' or not re.search(r'/' + re.escape(ident) + r'-[0-9]+-[0-9]+/?$', u.path) or u.query or u.fragment:
            raise ValueError('Ungültiger Direktlink')
        if x.get('detail_verified') is not True or checked(x['checked_at']) > overall + timedelta(minutes=2):
            raise ValueError('Detailprüfung fehlt oder nach Suchstand')
    ROOT.mkdir(parents=True, exist_ok=True)
    (ROOT / 'ratings').mkdir(exist_ok=True)
    registry_path = ROOT / 'first-discovered.json'
    with sync_lock():
        if registry_path.exists():
            registry = json.loads(registry_path.read_text(encoding='utf-8'))
            if not isinstance(registry, dict) or any(not re.fullmatch(r'[0-9]+', k) or (v is not None and not isinstance(v, str)) for k, v in registry.items()):
                raise ValueError('Ungültiges Fundzeitregister')
        else:
            # Existing IDs have no proven first discovery time. Never backdate them.
            registry = {}
            old_snapshot = ROOT / 'listings.json'
            if old_snapshot.exists():
                old = json.loads(old_snapshot.read_text(encoding='utf-8'))
                for item in old['listings']:
                    ident = item.get('id')
                    if isinstance(ident, str) and re.fullmatch(r'[0-9]+', ident): registry[ident] = None
        found_at = datetime.now(timezone.utc).isoformat()
        for x in entries:
            registry.setdefault(x['id'], found_at)
        snapshot_path = ROOT / 'listings.json'
        previous = json.loads(snapshot_path.read_text(encoding='utf-8')) if snapshot_path.exists() else {'listings': []}
        if not isinstance(previous, dict) or not isinstance(previous.get('listings'), list):
            raise ValueError('Ungültiger bestehender Datenbestand')
        old_time = previous.get('checked_at')
        old_dt = datetime.fromisoformat(old_time.replace('Z', '+00:00')) if old_time else None
        if old_dt is not None and old_dt.tzinfo is None:
            raise ValueError('Ungültiger bestehender Suchzeitpunkt')
        newer = old_dt is None or overall >= old_dt
        rows = {}
        for item in previous['listings']:
            if not isinstance(item, dict) or not isinstance(item.get('id'), str) or not re.fullmatch(r'[0-9]+', item['id']) or item['id'] in rows:
                raise ValueError('Ungültiger bestehender Treffer')
            rows[item['id']] = {**item, 'current_in_snapshot': False if newer else item.get('current_in_snapshot', True)}
        for item in entries:
            old = rows.get(item['id'])
            item_dt = datetime.fromisoformat(item['checked_at'].replace('Z', '+00:00'))
            old_checked = old.get('checked_at') if old else None
            old_item_dt = datetime.fromisoformat(old_checked.replace('Z', '+00:00')) if old_checked else None
            if old_item_dt is not None and old_item_dt.tzinfo is None:
                raise ValueError('Ungültiger bestehender Prüfzeitpunkt')
            if old_item_dt is None or item_dt >= old_item_dt:
                rows[item['id']] = {**item, 'first_discovered_at': registry[item['id']], 'current_in_snapshot': True if newer else bool(old and old.get('current_in_snapshot'))}
            elif newer:
                rows[item['id']]['current_in_snapshot'] = True
        atomic_json(registry_path, registry)
        snapshot = {'checked_at': data['checked_at'] if newer else old_time, 'scope': data['scope'] if newer else previous.get('scope'), 'listings': list(rows.values())}
        atomic_json(snapshot_path, snapshot)
    print(f"{len(entries)} einzeln geprüfte Treffer, Stand {data['checked_at']}")


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('command', choices=['sync', 'feedback'])
    p.add_argument('input', nargs='?')
    args = p.parse_args()
    if args.command == 'sync':
        if not args.input: p.error('sync benötigt eine JSON-Eingabedatei')
        sync(args.input)
    else:
        feedback()
