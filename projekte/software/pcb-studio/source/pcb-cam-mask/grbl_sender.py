"""GRBL serial transport. Serialized one-line-at-a-time sending; no automatic machine motion."""
import queue
import re
import threading
import time

import serial


class GrblSender:
    def __init__(self, port, baud=115200, serial_factory=serial.Serial):
        self.serial = serial_factory(port, baud, timeout=0.1, write_timeout=1)
        self.messages = queue.Queue()
        self._pending = queue.Queue()
        self._stop = threading.Event()
        self._command_lock = threading.Lock()
        self._desynced = False
        self.state = 'Unknown'
        self._thread = threading.Thread(target=self._reader, daemon=True)
        self._thread.start()

    def _reader(self):
        data = bytearray()
        while not self._stop.is_set():
            try:
                chunk = self.serial.read(256)
                for ch in chunk:
                    if ch in (10, 13):
                        if data:
                            line = data.decode('ascii', errors='replace').strip()
                            data.clear()
                            if line:
                                if line.startswith('<'):
                                    self.state = line[1:].split('|', 1)[0]
                                self.messages.put(line)
                                if line == 'ok' or line.startswith(('error:', 'ALARM:')):
                                    try:
                                        self._pending.get_nowait().put(line)
                                    except queue.Empty:
                                        pass
                    elif len(data) < 8192:
                        data.append(ch)
            except Exception as e:
                self.messages.put('SERIAL ERROR: ' + str(e))
                self._stop.set()

    def send_realtime(self, char):
        if char not in ('?', '!', '~', '\x18', '\x85'):
            raise ValueError('Unsupported realtime command')
        self.serial.write(char.encode('ascii'))

    def command(self, line, timeout=12):
        if not line or '\n' in line or '\r' in line:
            raise ValueError('Exactly one line required')
        with self._command_lock:
            if self._desynced:
                raise RuntimeError('GRBL reply desynchronized; close/reconnect before commands')
            waiter = queue.Queue(maxsize=1)
            self._pending.put(waiter)
            try:
                self.serial.write((line + '\n').encode('ascii'))
                reply=waiter.get(timeout=timeout)
                if reply.startswith('ALARM:'):
                    self._desynced=True
                    raise RuntimeError(reply+'; command acknowledgement uncertain')
                return reply
            except queue.Empty:
                self._desynced=True
                raise TimeoutError('No GRBL acknowledgement: STOP; do not retry blindly')
            except Exception:
                self._desynced=True
                raise

    def stream(self, lines, on_progress, cancelled):
        # Job caller must hold exclusive serial ownership throughout stream.
        if self._desynced:
            raise RuntimeError('GRBL reply desynchronized; close/reconnect before streaming')
        clean = [s.strip() for s in lines if s.strip() and not s.lstrip().startswith(('(', ';'))]
        for index, line in enumerate(clean, 1):
            if cancelled.is_set():
                return 'paused/cancelled by user; position may be incomplete'
            if self.state in ('Alarm', 'Door'):
                raise RuntimeError('Machine not ready: '+self.state)
            reply = self.command(line, timeout=25)
            on_progress(index, len(clean), line, reply)
            if reply != 'ok':
                raise RuntimeError(f'Line {index}: {reply}; stopped')
        # GRBL ok only means accepted into planner. Wait for physical Idle after last line.
        for _ in range(300):
            if cancelled.is_set():
                return 'paused/cancelled by user; position may be incomplete'
            self.send_realtime('?')
            time.sleep(.1)
            if self.state == 'Idle':
                return 'Completed: all lines acknowledged and GRBL reports Idle (not a physical inspection)'
            if self.state in ('Alarm','Door'):
                raise RuntimeError('Machine state after stream: '+self.state)
        raise TimeoutError('Final motion not confirmed Idle within 30 s; hold sent by caller')

    def close(self):
        self._stop.set()
        self.serial.close()
        self._thread.join(timeout=1)
