"""Explicit, review-only pocket NC. No inferred targets or machine approval."""
import json
import math
import re
from pathlib import Path
from shapely.affinity import affine_transform
from shapely.geometry import Polygon, LineString, Point
from shapely.ops import unary_union


def _polygons(geometry):
    if geometry.is_empty:
        return []
    if geometry.geom_type == 'Polygon':
        return [geometry]
    return [p for g in geometry.geoms for p in _polygons(g)]


def _audit(text, target, board, copper, fixture, radius, origin, depths):
    """Replay serialized modal motion, not planner paths."""
    x = y = z = None
    mode = None
    swept = {d: [] for d in depths}
    failures = []
    for line in text.splitlines():
        line = line.split('(')[0].strip()
        if not line:
            continue
        words = dict((a, float(v)) for a, v in re.findall(r'([XYZ])(-?\d+(?:\.\d+)?)', line))
        if 'G0' in line.split():
            mode = 0
        if 'G1' in line.split():
            mode = 1
        nx, ny, nz = words.get('X', x), words.get('Y', y), words.get('Z', z)
        if mode == 0 and z is not None and nz is not None and ((z < -1e-8 and (nx != x or ny != y)) or nz < z - 1e-8):
            failures.append('rapid_at_cut_depth')
        if mode == 1 and z is not None and nz is not None and min(z, nz) < -1e-8:
            if nx is None or ny is None or x is None or y is None:
                failures.append('unknown_position')
            else:
                footprint = LineString([(x + origin[0], y + origin[1]),
                                        (nx + origin[0], ny + origin[1])]).buffer(radius, resolution=32)
                if not board.covers(footprint):
                    failures.append('board_boundary')
                if footprint.intersects(copper):
                    failures.append('copper')
                if fixture is not None and footprint.intersects(fixture):
                    failures.append('fixture')
                if z < 0 and nz < 0 and abs(z - nz) < 1e-7:
                    for d in depths:
                        if z <= d + 1e-7:
                            swept[d].append(footprint)
        x, y, z = nx, ny, nz
    missing = {str(d): target.difference(unary_union(swept[d])) for d in depths}
    return failures, missing


def generate(targets, board, copper_top, copper_bottom, fixture, diameter, overlap_percent,
             max_depth_mm, cut_depth_mm, safe_z, feed, plunge, rpm, origin, output,
             *, plungeable=False, clearance_mm=0, strategy="straight"):
    """Write NC only for completely coverable, explicitly plungeable components.

    Unsafe targets produce exact missing polygons and no NC for that target.
    Fixture coordinates are physical machine XY; bottom polygons mirror in X.
    """
    from large_area_targets import validate_pocket_settings
    validate_pocket_settings(True, 'explicit', overlap_percent, max_depth_mm)
    if not all(math.isfinite(v) for v in (diameter, cut_depth_mm, safe_z, feed, plunge, rpm, clearance_mm)) or not (diameter > 0 and cut_depth_mm < 0 and safe_z > 0 and feed > 0 and plunge > 0 and rpm > 0 and clearance_mm >= 0):
        raise ValueError('Invalid pocket machining parameters')
    if not board.is_valid or board.is_empty:
        raise ValueError('Invalid board')
    if fixture is None or not fixture.is_valid:
        raise ValueError('Explicit valid fixture inventory required for pocket NC')
    if strategy not in ("straight", "concentric"):
        raise ValueError("Unsupported pocket strategy")
    radius = diameter / 2
    step = diameter * (1 - overlap_percent / 100)
    layers = math.ceil(abs(cut_depth_mm) / max_depth_mm)
    depths = [-min((i + 1) * max_depth_mm, abs(cut_depth_mm)) for i in range(layers)]
    result = []
    output = Path(output)
    output.mkdir(parents=True, exist_ok=True)
    for index, entry in enumerate(targets):
        if set(entry) != {'side', 'polygon_mm'} or entry['side'] not in ('top', 'bottom'):
            raise ValueError('Explicit side and polygon_mm required')
        pts = entry['polygon_mm']
        if not isinstance(pts, list) or len(pts) < 4 or pts[0] != pts[-1] or any(not isinstance(p, list) or len(p) != 2 or any(type(v) not in (float, int) or not math.isfinite(v) for v in p) for p in pts):
            raise ValueError('Invalid closed pocket polygon')
        source = Polygon(pts)
        if not source.is_valid or source.is_empty or source.area <= 0:
            raise ValueError('Invalid pocket polygon')
        mirror = lambda g: affine_transform(g, [-1, 0, 0, 1, board.bounds[0] + board.bounds[2], 0])
        target = mirror(source) if entry['side'] == 'bottom' else source
        copper = copper_top if entry['side'] == 'top' else copper_bottom
        if copper is None:
            raise ValueError('Missing copper geometry for pocket side')
        copper = mirror(copper) if entry['side'] == 'bottom' else copper
        blocked = copper.buffer(clearance_mm).union(fixture) if fixture is not None else copper.buffer(clearance_mm)
        # Reserve clearance for five-decimal NC rounding and polygonal buffer error.
        # Never use the nominal tangent boundary as a cutting centerline.
        serialization_margin = 0.001
        allowed = board.buffer(-radius - serialization_margin).difference(
            blocked.buffer(radius + serialization_margin))
        # The full candidate is the promised removal area, not merely its inset.
        # Centerlines may extend outside it only within the verified free envelope.
        centers = target.buffer(radius).intersection(allowed)
        lines = []
        if plungeable:
            for component in _polygons(centers):
                lo_x, lo_y, hi_x, hi_y = component.bounds
                y = lo_y
                while strategy == "straight" and y <= hi_y + step / 1000:
                    stripe = component.intersection(LineString([(lo_x - 1, y), (hi_x + 1, y)]))
                    def segments(g):
                        if g.geom_type == 'LineString' and g.length > 1e-7:
                            lines.append(g)
                        elif hasattr(g, 'geoms'):
                            for part in g.geoms:
                                segments(part)
                    segments(stripe)
                    y += step
                if strategy == "concentric":
                    inset = 0.0
                    while inset < max(hi_x - lo_x, hi_y - lo_y):
                        rings = component.buffer(-inset)
                        if rings.is_empty:
                            break
                        for region in _polygons(rings):
                            lines.extend(LineString(r.coords) for r in [region.exterior, *region.interiors])
                        inset += step / 2
                # Edges guarantee coverage of top and bottom extrema.
                lines.extend(LineString(r.coords) for r in [component.exterior, *component.interiors])
        sweep = unary_union([line.buffer(radius, resolution=32) for line in lines]) if lines else Polygon()
        missing = target.difference(sweep)
        reasons = []
        if not plungeable:
            reasons.append('nonplungeable_entry_unproven')
        if not board.covers(target):
            reasons.append('board_boundary')
        if not blocked.is_empty and target.intersects(blocked):
            reasons.append('copper_or_fixture_exclusion')
        if missing.area > 1e-5:
            reasons.append('incomplete_coverage')
        name = f'pocket_{entry["side"]}_{index}_REVIEW.nc'
        if not reasons:
            commands = ['(EXPLICIT POCKET REVIEW ONLY - DO NOT RUN WITHOUT VALIDATION)', 'G21 G90 G94',
                        f'G0 Z{safe_z:.3f}', f'M3 S{int(rpm)}']
            for depth in depths:
                for line in lines:
                    coords = list(line.coords)
                    start = coords[0]
                    commands += [f'G0 Z{safe_z:.3f}', f'G0 X{start[0]-origin[0]:.5f} Y{start[1]-origin[1]:.5f}',
                                 f'G1 Z{depth:.5f} F{plunge:.3f}']
                    commands += [f'G1 X{x-origin[0]:.5f} Y{y-origin[1]:.5f} F{feed:.3f}' for x, y in coords[1:]]
            commands += [f'G0 Z{safe_z:.3f}', 'M5', 'M2']
            text = '\n'.join(commands) + '\n'
            failures, residual = _audit(text, target, board, blocked, None, radius, origin, depths)
            if failures or any(g.area > 1e-5 for g in residual.values()):
                reasons.append('serialized_nc_audit_failed')
                missing = unary_union(list(residual.values()))
                if missing.is_empty:
                    missing = target.intersection(blocked.buffer(radius))
            else:
                (output / name).write_text(text, encoding='ascii')
        result.append(dict(side=entry['side'], nc_file=name if not reasons else None,
                           status='review_nc' if not reasons else 'omitted', reasons=reasons,
                           depth_layers_mm=depths, overlap_percent=overlap_percent,
                           missing_area_mm2=missing.area,
                           missing_wkt=missing.wkt if reasons else 'POLYGON EMPTY',
                           serialized_nc_audited=not reasons))
    return result
