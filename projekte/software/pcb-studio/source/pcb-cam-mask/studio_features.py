"""Standalone orchestration for Tk PCB Studio views and read-only GRBL settings.
UI values remain drafts until explicit user-initiated write and readback.
"""
import io
import re
import zipfile
from pathlib import Path

from PIL import Image
from gerbonara import GerberFile
import resvg_py


PARAMETERS = {
    0: ('Step pulse µs', int, 1, 255),
    1: ('Step idle ms', int, 0, 255),
    20: ('Soft limits', int, 0, 1),
    21: ('Hard limits', int, 0, 1),
    22: ('Homing', int, 0, 1),
    23: ('Homing direction mask', int, 0, 7),
    24: ('Homing locate mm/min', float, 1, 500),
    25: ('Homing seek mm/min', float, 1, 750),
    26: ('Debounce ms', int, 0, 1000),
    27: ('Pull-off mm', float, 0.1, 20),
    30: ('Spindle max RPM', int, 1, 30000),
    31: ('Spindle min RPM', int, 0, 30000),
    100: ('X steps/mm', float, 1, 5000),
    101: ('Y steps/mm', float, 1, 5000),
    102: ('Z steps/mm', float, 1, 5000),
    110: ('X max mm/min', float, 1, 10000),
    111: ('Y max mm/min', float, 1, 10000),
    112: ('Z max mm/min', float, 1, 10000),
    120: ('X accel mm/s²', float, 0.1, 1000),
    121: ('Y accel mm/s²', float, 0.1, 1000),
    122: ('Z accel mm/s²', float, 0.1, 1000),
    130: ('X travel mm', float, 1, 2000),
    131: ('Y travel mm', float, 1, 2000),
    132: ('Z travel mm', float, 1, 2000),
}


def parse_settings(lines):
    found = {}
    for line in lines:
        m = re.match(r'^\$(\d+)\s*=\s*([-+]?\d+(?:\.\d+)?)', line)
        if m:
            found[int(m.group(1))] = m.group(2)
    return found


def validate_parameter(key, raw):
    label, converter, minimum, maximum = PARAMETERS[key]
    value = converter(raw)
    if not minimum <= value <= maximum:
        raise ValueError(f'${key} {label}: außerhalb {minimum}…{maximum}')
    return str(value)


def copper_preview(zip_path, max_width=1100):
    """Render top copper for visual inspection; never substitute for CAM verification."""
    with zipfile.ZipFile(zip_path) as z:
        matching = [m for m in z.infolist() if Path(m.filename).suffix.lower() == '.gtl']
        if len(matching) != 1:
            raise ValueError('Top-Gerber .GTL fehlt oder ist mehrdeutig')
        data = z.read(matching[0])
    import tempfile
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / 'copper.gtl'
        path.write_bytes(data)
        svg = str(GerberFile.open(path).to_svg(fg='#c07937', bg='#183129'))
    # resvg's Windows backend needs explicit pixel dimensions.
    m = re.search(r'viewBox="[^"]*\s([\d.]+)\s([\d.]+)"', svg)
    if not m:
        raise ValueError('Gerber preview has no viewBox')
    w, h = map(float, m.groups())
    px_w = min(max_width, max(100, round(w * 18)))
    px_h = max(100, round(px_w * h / w))
    svg = re.sub(r'(<svg\b[^>]*?)\bwidth="[^"]+"', rf'\g<1>width="{px_w}px"', svg, count=1)
    svg = re.sub(r'(<svg\b[^>]*?)\bheight="[^"]+"', rf'\g<1>height="{px_h}px"', svg, count=1)
    return Image.open(io.BytesIO(resvg_py.svg_to_bytes(svg_string=svg))).convert('RGB')
