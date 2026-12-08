"""Hermes tools for read-only infrastructure and registration plans."""
import ipaddress
import json
from pathlib import Path
import re
import subprocess
import sys

DESKTOP = Path.home() / 'Desktop'


def invoke(script, args=()):
    try:
        result = subprocess.run([sys.executable, '-B', str(DESKTOP / script), *args],
                                capture_output=True, timeout=120)
        value = json.loads(result.stdout)
        return {'exit_code': result.returncode, 'result': value}
    except (OSError, ValueError, subprocess.TimeoutExpired):
        return {'error': 'Script failed or did not produce JSON. Live registration requires a local interactive terminal.'}


def inventory(params, **kwargs):
    return json.dumps(invoke('infrastruktur_inventar.py'))


def scan(params, **kwargs):
    result = invoke('infrastruktur_ip_scan.py', ['--commands-only'] if params.get('commands_only') else [])
    rows = result.get('result', {}).get('adressen', [])
    if params.get('status'):
        result.get('result', {})['adressen'] = [r for r in rows if r['status'] == params['status']]
    return json.dumps(result)


def plan(params, **kwargs):
    try:
        name = params['name']
        if not re.fullmatch(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?', name):
            raise ValueError()
        ip = str(ipaddress.IPv4Address(params['ip']))
        gid, port = params['guest_id'], params['port']
        if type(gid) is not int or not 100 <= gid <= 999999999 or type(port) is not int or not 1 <= port <= 65535:
            raise ValueError()
        mode = params['mode']
        if mode not in ('live', 'remove', 'fixture'):
            raise ValueError()
    except (KeyError, TypeError, ValueError):
        return json.dumps({'error': 'Invalid service parameters'})
    return json.dumps(invoke('infrastruktur_bereitstellen.py', ['--name', name, '--ip', ip,
                         '--guest-id', str(gid), '--port', str(port)] + ([] if mode == 'live' else ['--' + mode])))


def register(ctx):
    definitions = [
        ('lan_inventar', 'Read live Proxmox, DNS, Caddy, NetBox and Kuma inventory.', {}, [], inventory),
        ('lan_ip_scan', 'Run the local scan helper and list its reservations. No reply is not proof of availability.',
         {'commands_only': {'type': 'boolean'}, 'status': {'type': 'string', 'enum': ['reserviert', 'belegt', 'laut_ping_frei', 'broadcast', 'unbekannt']}}, [], scan),
        ('lan_service_plan', 'Plan registration against live infrastructure, inspect removal candidates, or simulate registration. Never writes production.',
         {'name': {'type': 'string'}, 'ip': {'type': 'string'}, 'guest_id': {'type': 'integer'}, 'port': {'type': 'integer'},
          'mode': {'type': 'string', 'enum': ['live','remove','fixture']}}, ['name','ip','guest_id','port','mode'], plan),
    ]
    for name, description, properties, required, handler in definitions:
        ctx.register_tool(name=name, toolset='lan-infrastruktur', handler=handler,
                          schema={'name': name, 'description': description, 'parameters': {'type': 'object',
                                   'properties': properties, 'required': required, 'additionalProperties': False}})
