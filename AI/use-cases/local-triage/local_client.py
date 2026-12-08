"""Local Jev-compatible client. JSON file argument or stdin; JSON stdout.
Starts the loopback-only, offline model server on demand. No cloud fallback.
"""
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parent
BASE = 'http://127.0.0.1:8766'


def main():
    data = json.loads(Path(sys.argv[1]).read_text(encoding='utf-8') if len(sys.argv) > 1 else sys.stdin.read())
    data.setdefault('model', 'local')
    from jevlocal.models import SystemOneRequest
    SystemOneRequest.model_validate(data)
    try:
        urllib.request.urlopen(BASE + '/health', timeout=3).close()
    except (OSError, urllib.error.URLError):
        env = dict(os.environ, JEVLOCAL_SCORER='hf', JEVLOCAL_MODEL='Qwen/Qwen2.5-1.5B-Instruct', JEVLOCAL_CHAT='1', HF_HUB_OFFLINE='1', TRANSFORMERS_OFFLINE='1')
        flags = subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP
        subprocess.Popen([str(ROOT / '.venv/Scripts/pythonw.exe'), str(ROOT / 'background_server.pyw')], cwd=ROOT, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=flags)
        for _ in range(60):
            try:
                urllib.request.urlopen(BASE + '/health', timeout=2).close()
                break
            except (OSError, urllib.error.URLError):
                time.sleep(1)
        else:
            raise RuntimeError('Local server did not start; inspect server.log')
    request = urllib.request.Request(BASE + '/v1/systemone', data=json.dumps(data).encode(), headers={'Content-Type': 'application/json'}, method='POST')
    with urllib.request.urlopen(request, timeout=300) as response:
        result = json.load(response)
    if result.get('model') != 'Qwen/Qwen2.5-1.5B-Instruct':
        raise RuntimeError('Unexpected backend: refusing dummy/other model output')
    print(json.dumps(result, ensure_ascii=True))


if __name__ == '__main__':
    main()
