"""Windowless, offline, loopback-only JEV service; single instance via socket."""
import os
from pathlib import Path
import socket
import sys

ROOT = Path(__file__).resolve().parent
os.chdir(ROOT)
os.environ.update(JEVLOCAL_SCORER='hf', JEVLOCAL_MODEL='Qwen/Qwen2.5-1.5B-Instruct', JEVLOCAL_CHAT='1', HF_HUB_OFFLINE='1', TRANSFORMERS_OFFLINE='1')
log = (ROOT / 'server.log').open('a', encoding='utf-8', buffering=1)
sys.stdout = log
sys.stderr = log
sys.stdin = open(os.devnull)

if __name__ == '__main__':
    try:
        listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        listener.bind(('127.0.0.1', 8766))
        listener.listen(128)
    except OSError:
        sys.exit(0)
    import uvicorn
    config = uvicorn.Config('jevlocal.app:app', host='127.0.0.1', port=8766, log_config=None, access_log=False)
    uvicorn.Server(config).run(sockets=[listener])
