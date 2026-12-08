"""Conservative static time estimate for generated, simple GRBL G0/G1 jobs.
Not a motion planner: acceleration, look-ahead, spindle ramp and tool changes omitted.
"""
import math
import re
from pathlib import Path

WORDS = re.compile(r'([A-Z])\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+))')


def estimate(lines, rapid_xy=750.0, rapid_z=750.0):
    if not (0 < rapid_xy <= 10000 and 0 < rapid_z <= 10000):
        raise ValueError('Rapid limits must be positive mm/min')
    pos = dict(X=0.0, Y=0.0, Z=0.0)
    absolute, millimeters, motion, feed = True, True, 0, None
    minutes = 0.0
    moves = 0
    for number, raw in enumerate(lines, 1):
        code = re.sub(r'\([^)]*\)|;.*', '', raw.upper()).strip()
        if not code:
            continue
        if '$' in code or '%' in code:
            raise ValueError(f'Line {number}: unsupported command')
        words = [(a, float(v)) for a, v in WORDS.findall(code)]
        for a, v in words:
            if a == 'G':
                if v == 90: absolute = True
                elif v == 91: absolute = False
                elif v == 21: millimeters = True
                elif v == 20: millimeters = False
                elif v in (0, 1): motion = int(v)
                elif v in (2, 3, 4): raise ValueError(f'Line {number}: arc/dwell not estimated')
            elif a == 'F':
                feed = v * (25.4 if not millimeters else 1)
        target = pos.copy()
        for a, v in words:
            if a in target:
                scaled = v * (25.4 if not millimeters else 1)
                target[a] = scaled if absolute else pos[a] + scaled
        dx, dy, dz = (target[a] - pos[a] for a in 'XYZ')
        planar = math.hypot(dx, dy)
        length = math.hypot(planar, dz)
        if length:
            if motion == 0:
                # simultaneous-axis move cannot finish faster than either constrained axis
                minutes += max(planar / rapid_xy, abs(dz) / rapid_z)
            elif motion == 1:
                if feed is None or feed <= 0:
                    raise ValueError(f'Line {number}: missing/invalid feed')
                minutes += length / feed
            moves += 1
        pos = target
    return {'minutes_lower_bound': round(minutes, 2), 'moves': moves,
            'note': 'Untergrenze ohne Beschleunigung, Werkzeugwechsel, Spindelanlauf oder Bedienzeit'}


def format_duration(minutes):
    """Display a duration as whole seconds, rounding upward for lower bounds."""
    if not math.isfinite(minutes) or minutes < 0:
        raise ValueError('Duration must be finite and nonnegative')
    total=math.ceil(minutes*60)
    hours,remainder=divmod(total,3600)
    mins,secs=divmod(remainder,60)
    parts=[]
    if hours:parts.append(f'{hours} '+('Stunde' if hours==1 else 'Stunden'))
    if mins:parts.append(f'{mins} '+('Minute' if mins==1 else 'Minuten'))
    if secs or not parts:parts.append(f'{secs} '+('Sekunde' if secs==1 else 'Sekunden'))
    return ' '.join(parts)


def estimate_jobs(folder, rapid_xy=750, rapid_z=750):
    jobs = {}
    for path in sorted(Path(folder).glob('*.nc')):
        jobs[path.name] = estimate(path.read_text(encoding='ascii').splitlines(), rapid_xy, rapid_z)
    return jobs
