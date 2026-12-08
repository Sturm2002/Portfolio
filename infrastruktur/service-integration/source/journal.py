"""Fail-closed, local-filesystem operation journal.

Only fixed operation names and states are persisted; no user data or errors.
The lock file is persistent and must never be removed while clients may run.
"""
import json
import os
from pathlib import Path
import tempfile
import uuid


class JournalError(RuntimeError):
    pass


class Journal:
    OPERATIONS = frozenset({'create_project', 'orchestration', 'caddy', 'netbox', 'vault', 'dns'})
    STATES = frozenset({'in_progress', 'succeeded', 'failed'})

    def __init__(self, path):
        self.path = Path(path)
        self.lock_path = self.path.with_name(self.path.name + '.lock')
        self.run_id = str(uuid.uuid4())
        self._lock = None
        self._active = False

    def __enter__(self):
        if self._lock is not None:
            raise JournalError('journal already locked')
        self._lock = open(self.lock_path, 'a+b')
        try:
            if os.name == 'nt':
                import msvcrt
                self._lock.seek(0, os.SEEK_END)
                if self._lock.tell() == 0:
                    self._lock.write(b'0')
                    self._lock.flush()
                self._lock.seek(0)
                msvcrt.locking(self._lock.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(self._lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            record = self._read()
            if record and record['state'] in {'in_progress', 'failed'}:
                raise JournalError('unresolved operation; inspect and resolve manually')
            return self
        except BaseException:
            self._lock.close()
            self._lock = None
            raise

    def __exit__(self, *args):
        self._lock.close()
        self._lock = None
        self._active = False

    def _read(self):
        try:
            with self.path.open('r', encoding='utf-8') as stream:
                data = json.load(stream)
        except FileNotFoundError:
            return None
        except (OSError, ValueError) as exc:
            raise JournalError('unreadable journal') from exc
        try:
            if (type(data) is not dict or set(data) != {'run_id', 'operation', 'state'}
                    or not isinstance(data['run_id'], str)
                    or not isinstance(data['operation'], str) or not isinstance(data['state'], str)
                    or data['operation'] not in self.OPERATIONS or data['state'] not in self.STATES
                    or str(uuid.UUID(data['run_id'])) != data['run_id']):
                raise ValueError()
        except (ValueError, TypeError, KeyError):
            raise JournalError('invalid journal') from None
        return data

    def _write(self, data):
        temp = None
        try:
            with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=self.path.parent,
                                             prefix='.journal-', delete=False) as stream:
                temp = stream.name
                json.dump(data, stream, separators=(',', ':'))
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(temp, self.path)
            temp = None
            if os.name != 'nt':
                fd = os.open(self.path.parent, os.O_RDONLY)
                try:
                    os.fsync(fd)
                finally:
                    os.close(fd)
        finally:
            if temp is not None:
                os.unlink(temp)

    def start(self, operation):
        if self._lock is None or self._active:
            raise JournalError('journal not locked or operation already active')
        if operation not in self.OPERATIONS:
            raise ValueError('invalid operation')
        record = self._read()
        if record and record['state'] in {'in_progress', 'failed'}:
            raise JournalError('unresolved operation; inspect and resolve manually')
        self._write({'run_id': self.run_id, 'operation': operation, 'state': 'in_progress'})
        self._active = True

    def finish(self, state):
        if self._lock is None or not self._active:
            raise JournalError('no active operation')
        if state not in {'succeeded', 'failed'}:
            raise ValueError('invalid terminal state')
        record = self._read()
        if not record or record['run_id'] != self.run_id or record['state'] != 'in_progress':
            raise JournalError('journal changed')
        record['state'] = state
        self._write(record)
        self._active = False
