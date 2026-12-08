"""UVtools-backed, independently reopened single-layer PWMA export.

This is a file-format conversion, not a printer or photochemistry validation.
"""
import io
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import zipfile

from PIL import Image, ImageChops

RESOLUTION = (3840, 2400)


def _default_candidates():
    roots = [os.environ.get('PROGRAMFILES'), os.environ.get('PROGRAMFILES(X86)'),
             os.environ.get('LOCALAPPDATA')]
    for root in filter(None, roots):
        base = Path(root)
        yield base / 'UVtools' / 'UVtoolsCmd.exe'
        yield base / 'Programs' / 'UVtools' / 'UVtoolsCmd.exe'
    # Verified portable release lives outside the prunable Hermes scratch cache.
    local = os.environ.get('LOCALAPPDATA')
    if local:
        yield Path(local) / 'PCBStudio' / 'Tools' / 'UVtools' / 'v7.1.2' / 'portable' / 'UVtoolsCmd.exe'
    yield Path(__file__).resolve().parent / 'UVtoolsCmd.exe'


def resolve_uvtools_cmd(executable=None):
    """Find a real converter, never silently downgrade native export to PNG."""
    if executable:
        found = shutil.which(str(executable)) or executable
        candidate = Path(found)
        if candidate.is_file():
            return candidate
        raise FileNotFoundError(f'UVtoolsCmd executable not found: {executable}; native PWMA export requires UVtoolsCmd')
    for name in ('UVtoolsCmd.exe', 'UVtoolsCmd'):
        found = shutil.which(name)
        if found and Path(found).is_file():
            return Path(found)
    for candidate in _default_candidates():
        if candidate.is_file():
            return candidate
    raise FileNotFoundError('UVtoolsCmd not found; native PWMA export requires UVtoolsCmd. Install UVtools or select its executable.')


def _command(executable, *args):
    result = subprocess.run([str(executable), *map(str, args)], capture_output=True,
                            text=True, errors='replace', timeout=120)
    if result.returncode or 'Unhandled exception' in result.stdout + result.stderr:
        raise RuntimeError(f'UVtools command failed: {result.stdout[-1500:]} {result.stderr[-1500:]}')
    return result.stdout


def export_pwma(png, output, executable, exposure_seconds):
    """Convert PNG through a temporary SL1 archive, then reopen and compare layer.

    UVtools ImageFile.Convert directly throws NotSupportedException in v7.1.2.
    The intermediate SL1 is never offered as a printer artifact.
    """
    png, output = Path(png), Path(output)
    executable = shutil.which(str(executable)) or str(executable)
    if not Path(executable).is_file():
        raise FileNotFoundError(f'UVtoolsCmd executable not found: {executable}')
    if not math.isfinite(exposure_seconds) or exposure_seconds <= 0:
        raise ValueError('Exposure must be positive and finite')
    with Image.open(png) as image:
        if image.size != RESOLUTION:
            raise ValueError(f'Expected {RESOLUTION} image, got {image.size}')
        source = image.convert('L').copy()
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        sl1 = tmp / 'mask.sl1'
        candidate = tmp / 'mask.pwma'
        layer = io.BytesIO()
        source.save(layer, format='PNG')
        config = ('action = print\njobDir = mask\n'
                  f'expTime = {exposure_seconds:g}\nexpTimeFirst = {exposure_seconds:g}\n'
                  'layerHeight = 0.05\nnumFade = 0\nnumFast = 1\nnumSlow = 0\n'
                  'printerModel = SL1\n')
        with zipfile.ZipFile(sl1, 'w') as archive:
            archive.writestr('config.ini', config)
            archive.writestr('prusaslicer.ini', '')
            archive.writestr('mask00000.png', layer.getvalue())
        _command(executable, 'convert', sl1, 'pwma', candidate)
        if not candidate.is_file() or candidate.stat().st_size == 0:
            raise RuntimeError('UVtools produced no PWMA file')
        properties = _command(executable, 'print-properties', candidate)
        expected = {'ResolutionX': '3840', 'ResolutionY': '2400',
                    'LayerCount': '1', 'MachineName': 'Photon Mono 4K'}
        for key, value in expected.items():
            if not re.search(rf'^{re.escape(key)}: {re.escape(value)}\s*$', properties, re.M):
                raise RuntimeError(f'PWMA reopened with unexpected {key}: expected {value}')
        match = re.search(r'^ExposureTime: ([\d.]+)\s*$', properties, re.M)
        if not match or abs(float(match.group(1)) - exposure_seconds) > 0.01:
            raise RuntimeError('PWMA exposure did not survive conversion')
        extracted = tmp / 'layers'
        _command(executable, 'extract', candidate, extracted, '--content', 'Layers')
        layers = list(extracted.rglob('*.png'))
        if len(layers) != 1:
            raise RuntimeError(f'Expected one decoded layer, got {len(layers)}')
        with Image.open(layers[0]) as decoded:
            if decoded.size != RESOLUTION:
                raise RuntimeError(f'PWMA layer resolution changed: {decoded.size}')
            # PWMA RLE stores 4-bit grayscale: the 8-bit source is quantized.
            difference = ImageChops.difference(source, decoded.convert('L'))
            maximum = difference.getextrema()[1]
            if maximum > 16:
                raise RuntimeError(f'PWMA layer differs from source by {maximum} gray levels')
        os.replace(candidate, output)
    return {'path': str(output), 'resolution': list(RESOLUTION), 'layers': 1,
            'exposure_seconds': exposure_seconds, 'max_grayscale_difference': maximum,
            'verification': 'UVtools reopened properties and extracted layer; no printer test'}
