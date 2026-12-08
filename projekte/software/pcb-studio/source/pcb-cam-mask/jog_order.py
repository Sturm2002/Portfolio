"""Conservative NC block ordering; never infers fixture height from Gerbers."""
import json
import math
from collections import Counter
from pathlib import Path

from shapely.geometry import LineString, Polygon
from profile_nc_jogs import blocks, endpoint, metric, xy


def _fixture(spec, safe_z, radius, allowance=0):
    if not isinstance(spec, dict) or spec.get('datum') != 'work_z_mm' or spec.get('complete_obstacle_inventory') is not True:
        raise ValueError('fixture datum and complete obstacle inventory must be explicitly certified')
    if type(safe_z) not in (int, float) or not math.isfinite(safe_z) or type(radius) not in (int, float) or not math.isfinite(radius) or radius <= 0:
        raise ValueError('unknown cutter radius')
    if type(allowance) not in (int, float) or not math.isfinite(allowance) or not 0 <= allowance <= 5:
        raise ValueError('invalid fixture XY allowance')
    obstacles = []
    for item in spec.get('obstacles', []):
        height = item['top_z_mm']
        polygon = Polygon(item['polygon_xy_mm'])
        if type(height) not in (int, float) or not math.isfinite(height) or not polygon.is_valid or polygon.is_empty or polygon.area <= 0:
            raise ValueError('invalid fixture obstacle')
        obstacles.append((polygon.buffer(radius + allowance + .001), height))
    if not obstacles or type(spec.get('stock_top_z_mm')) not in (int, float):
        raise ValueError('stock height and fixture polygons are required')
    stock = spec['stock_top_z_mm']
    if not math.isfinite(stock) or safe_z <= stock:
        raise ValueError('safe Z does not clear stock')
    return obstacles


def optimize_nc(path, spec, safe_z, radius, allowance=0):
    """Return (changed, reason); preserve the file exactly on any uncertainty."""
    try:
        obstacles = _fixture(spec, safe_z, radius, allowance)
        prefix, parts, suffix = blocks(path.read_text(encoding='ascii'))
        if len(parts) < 2:
            return False, 'fewer than two paths'
        # Only path blocks of identical machining operation may move. The caller
        # supplies one isolation file at a time; reject unfamiliar in-block commands.
        for part in parts:
            if (not part[0].startswith('G0 X') or not any(s.startswith('G0 Z') for s in part)
                    or any(s.startswith(('M0', 'M2', 'G0 X')) for s in part[1:])):
                raise ValueError('unrecognized block or operation barrier')
        expected_rapid = f'G0 Z{safe_z:.3f}'
        if any(line.startswith('G0 Z') and line.strip() != expected_rapid
               for line in prefix + [line for part in parts for line in part] + suffix):
            raise ValueError('NC rapid Z differs from certified safe Z')
        def clear(a, b):
            route = LineString([a, b])
            return all(safe_z > height or not route.intersects(poly) for poly, height in obstacles)
        # The original program remains unmodified if its existing travel is
        # unsafe; a different ordering cannot make an unsafe first entry safe.
        if any(not clear(endpoint(left), xy(right[0])) for left, right in zip(parts, parts[1:])):
            return False, 'original rapid fixture clearance unverified'

        remaining = list(enumerate(parts[1:], 1))
        ordered = [parts[0]]
        while remaining:
            start = endpoint(ordered[-1])
            def route_ok(part):
                return clear(start, xy(part[0]))
            candidates = [(math.dist(start, xy(part[0])), i, j) for j, (i, part) in enumerate(remaining) if route_ok(part)]
            if not candidates:
                return False, 'no fixture-cleared route to remaining path'
            _, _, j = min(candidates)
            ordered.append(remaining.pop(j)[1])
        if Counter(map(tuple, parts)) != Counter(map(tuple, ordered)):
            raise ValueError('cut block mismatch')
        if metric(ordered) >= metric(parts) - 1e-9:
            return False, 'no shorter fixture-cleared ordering'
        path.write_text(''.join(prefix + [line for part in ordered for line in part] + suffix), encoding='ascii')
        return True, 'fixture-cleared path ordering; machine setup still requires verification'
    except (ValueError, KeyError, TypeError, IndexError) as exc:
        return False, f'fixture clearance unverified: {exc}'


def optimize_output(directory, fixture_file, safe_z, radii, allowance=0):
    try:
        spec = json.loads(Path(fixture_file).read_text(encoding='utf-8')) if fixture_file else None
    except (OSError, ValueError) as exc:
        spec = None
        error = str(exc)
    else:
        error = 'no explicit fixture geometry and measured travel heights'
    result = {}
    for name, radius in radii.items():
        path = Path(directory) / name
        result[name] = optimize_nc(path, spec, safe_z, radius, allowance) if spec is not None else (False, error)
    return {name: {'reordered': changed, 'reason': reason} for name, (changed, reason) in result.items()}
