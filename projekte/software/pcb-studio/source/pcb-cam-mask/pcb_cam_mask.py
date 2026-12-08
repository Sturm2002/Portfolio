"""Offline PCB CAM candidate: Gerber/Excellon -> GRBL and mask exposure PNG.
Never run generated G-code without visual review, tool calibration and dry run.
"""
import argparse
import io
import json
import math
import time
import re
import warnings
import sys
import zipfile
import os
import tempfile
from pathlib import Path

from gerbonara import ExcellonFile, GerberFile
from PIL import Image, ImageOps, ImageFilter
from shapely.geometry import LineString, Point, Polygon, box
from shapely.ops import unary_union
from shapely.affinity import affine_transform
import resvg_py

# Geometry differences are expensive on dense real-board contours. The full
# exterior-entered boundary remains the conservative fallback.
FINE_OPT_MAX_CONTOUR_POINTS = 512
FINE_OPT_MAX_ARC_CANDIDATES = 32
FINE_OPT_DEADLINE_SECONDS = 4.0


class ProgressEmitter:
    """Monotonic conservative phase milestones; counts are actual processed items."""

    BOUNDS = {'staged_geometry_contours': (40, 44),
              'staged_geometry_clearance': (44, 48),
              'staged_geometry_sweep': (48, 52),
              'staged_geometry_candidates': (52, 56),
              'staged_geometry_nc': (56, 60),
              'input_files': (0, 5), 'gerber_files': (5, 10),
              'copper_top': (10, 40), 'staged_geometry': (40, 60),
              'top_paths': (40, 65), 'copper_bottom': (65, 75),
              'drill_files': (75, 85), 'mask': (85, 92),
              'pwma': (92, 98), 'verified': (98, 99)}

    def __init__(self):
        self.percent = 0

    def update(self, phase, completed, total):
        if total < 0 or not 0 <= completed <= total:
            raise ValueError('Invalid progress counts')
        start, end = self.BOUNDS.get(phase, (0, 0))
        fraction = completed / total if total else 0
        self.percent = max(self.percent, min(99, int(start + (end - start) * fraction)))
        print('PCB_PROGRESS ' + json.dumps(dict(phase=phase, completed=completed,
                                                 total=total, percent=self.percent)), flush=True)

    def verified(self):
        self.update('verified', 1, 1)
        print('PCB_PROGRESS ' + json.dumps(dict(phase='complete', completed=1,
                                                 total=1, percent=100)), flush=True)


class PreviewSnapshots:
    """Publish revisioned, preview-only JSON without exposing candidate motion."""

    def __init__(self, output):
        self.output = Path(output)
        self.sequence = 0
        self.stage_revisions = {}
        self.drafts = {}

    def publish(self, preview, stage, draft_paths=None, candidate=None):
        document = dict(preview)
        document['layers'] = dict(preview['layers'])
        if stage != 'final':
            for key in ('cut', 'isolation', 'rapid', 'z', 'outline_cut',
                        'back_cut', 'back_isolation', 'back_rapid', 'back_z'):
                document['layers'][key] = []
            document['cut_tools'] = []
            document['back_cut_tools'] = []
            document['cut_tool_groups'] = []
            document['z_transitions'] = []
            document['omitted_regions'] = []
        self.sequence += 1
        self.stage_revisions[stage] = self.stage_revisions.get(stage, 0) + 1
        if stage != 'final':
            if draft_paths is not None:
                self.drafts[stage] = draft_paths
            document['draft_paths'] = {'stage': stage, 'paths': self.drafts.get(stage, ()),
                                       'update': 'replace', 'revision': self.stage_revisions[stage],
                                       'meaning': 'uncertified_candidate_geometry_not_NC'}
            if candidate is not None:
                document['fine_access'] = candidate
        else:
            document.pop('draft_paths', None)
            document.pop('fine_access', None)
        document.update(preview_stage='generated' if stage == 'final' else 'partial', partial_stage=stage,
                        sequence=self.sequence, stage_revision=self.stage_revisions[stage],
                        preparation_status='Geprüfte NC-Schnitte' if stage == 'final' else 'Berechnung läuft')
        self.output.mkdir(parents=True, exist_ok=True)
        destination = self.output / 'preview_partial.json'
        temporary = None
        try:
            with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=self.output,
                                             prefix='.preview_', suffix='.tmp', delete=False) as stream:
                temporary = Path(stream.name)
                json.dump(document, stream, separators=(',', ':'))
            deadline = time.monotonic() + 1.5
            while True:
                try:
                    os.replace(temporary, destination)
                    break
                except PermissionError as exc:
                    if os.name != 'nt' or getattr(exc, 'winerror', None) not in (5, 32) or time.monotonic() >= deadline:
                        raise
                    time.sleep(.025)
        finally:
            if temporary is not None:
                temporary.unlink(missing_ok=True)
        print('PCB_PREVIEW ' + json.dumps(dict(path=str(destination.resolve()), stage=stage,
                                               sequence=self.sequence)), flush=True)


def remove_partial_preview(out):
    try:
        (out / 'preview_partial.json').unlink(missing_ok=True)
    except PermissionError as exc:
        if os.name != 'nt' or getattr(exc, 'winerror', None) not in (5, 32):
            raise
        # A reader may still own the old snapshot; never mask the original failure.
        print('PCB_PREVIEW_CLEANUP_DEFERRED ' + str(out / 'preview_partial.json'), flush=True)


def source_files(src, out):
    if src.is_dir():
        return [p for p in src.rglob('*') if p.is_file()]
    if src.suffix.lower() != '.zip':
        raise ValueError('Input must be directory or ZIP')
    target = out / 'input'
    target.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(src) as z:
        for item in z.infolist():
            if item.is_dir():
                continue
            p = Path(item.filename)
            if p.is_absolute() or '..' in p.parts or len(item.filename) > 240 or item.file_size > 30_000_000:
                raise ValueError(f'Unsafe ZIP member: {item.filename}')
            dest = target.joinpath(*p.parts)
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(z.read(item))
    return [p for p in target.rglob('*') if p.is_file()]


def select(files, extension, required=True):
    found = [p for p in files if p.suffix.lower() == extension.lower()]
    if len(found) != 1 and required:
        raise ValueError(f'Expected exactly one {extension} file, found {len(found)}. Specify unambiguous input.')
    return found[0] if len(found) == 1 else None


def primitive_geometry(p):
    kind = type(p).__name__
    if kind == 'Line':
        return LineString([(p.x1, p.y1), (p.x2, p.y2)]).buffer(p.width / 2, quad_segs=12)
    if kind == 'Circle':
        return Point(p.x, p.y).buffer(p.r, quad_segs=24)
    if kind == 'Rectangle':
        return box(p.x-p.w/2, p.y-p.h/2, p.x+p.w/2, p.y+p.h/2)
    if kind == 'ArcPoly':
        if any(c is not None for c in p.arc_centers):
            raise ValueError('ArcPoly with unflattened arcs: refuse unsafe approximation')
        return Polygon(p.outline)
    raise ValueError(f'Unsupported copper primitive: {kind}')


def copper_geometry(file, progress=None, phase='copper_top'):
    # Gerber polarity is sequential: a later dark feature restores copper in
    # an earlier clear region (notably the U1 traces after the ground clearance).
    copper = Polygon()
    batch = []
    polarity = None
    saw_dark = False

    def apply(current, shapes, dark):
        if not shapes:
            return current
        merged = unary_union(shapes)
        return current.union(merged) if dark else current.difference(merged)

    total = len(file.objects)
    for index, obj in enumerate(file.objects, 1):
        for p in obj.to_primitives():
            if polarity is not None and polarity != p.polarity_dark:
                copper = apply(copper, batch, polarity)
                batch = []
            polarity = p.polarity_dark
            saw_dark |= polarity
            batch.append(primitive_geometry(p))
        if progress and (index == total or index % max(1, total // 100) == 0):
            progress.update(phase, index, total)
    if not saw_dark:
        raise ValueError('No copper features')
    return apply(copper, batch, polarity)

def minimum_island_gap(copper):
    """Measured shortest distance between disconnected copper polygons, if available."""
    parts = list(copper.geoms) if copper.geom_type == 'MultiPolygon' else [copper]
    distances = (first.distance(second) for i, first in enumerate(parts)
                 for second in parts[i + 1:])
    return min(distances, default=None)


def isolation_geometry(copper, nominal_diameter_mm, diameter_tolerance_mm=0, copper_clearance_mm=0):
    """Return safe tool-centre envelope and blocked gaps between separate copper islands.

    A blocked-gap report is limited to pairs of disconnected copper polygons; it
    does not certify access to every pocket or channel on a complex PCB.
    """
    if (any(not math.isfinite(v) for v in (nominal_diameter_mm, diameter_tolerance_mm, copper_clearance_mm))
            or not 0 < nominal_diameter_mm < 5 or not 0 <= diameter_tolerance_mm <= .5
            or not 0 <= copper_clearance_mm <= .5
            or nominal_diameter_mm + diameter_tolerance_mm + 2*copper_clearance_mm >= 5):
        raise ValueError('Isolation diameter/tolerance/clearance outside conservative bounds')
    radius = nominal_diameter_mm/2 + diameter_tolerance_mm/2 + copper_clearance_mm
    parts = list(copper.geoms) if copper.geom_type == 'MultiPolygon' else [copper]
    blocked = []
    for i, first in enumerate(parts):
        for j in range(i + 1, len(parts)):
            second = parts[j]
            gap = first.distance(second)
            if gap <= 2*radius + 1e-9:
                overlap = first.buffer(radius, quad_segs=16).intersection(second.buffer(radius, quad_segs=16))
                blocked.append(dict(copper_islands=[i, j], minimum_gap_mm=gap,
                                    overlap_area_mm2=overlap.area))
    return copper.buffer(radius, quad_segs=16), blocked


def planned_isolation_paths(copper, board, diameter, tolerance, clearance, passes, step, allowance, repeats, origin):
    """Plan explicitly requested single-cutter offsets; audit serialized sweeps."""
    if not isinstance(passes, int) or not 1 <= passes <= 8 or not isinstance(repeats, int) or not 0 <= repeats <= 2:
        raise ValueError('Isolation pass/repeat counts outside bounds')
    if any(not math.isfinite(v) for v in (step, allowance)) or not .01 <= step <= 2 or not 0 <= allowance <= .3:
        raise ValueError('Isolation radial step/finish allowance outside bounds')
    radius = (diameter + tolerance)/2
    offsets = [radius + clearance + allowance + i*step for i in range(passes)]
    if allowance:
        offsets.append(radius + clearance + .001)
    paths, audit = [], []
    previous = None
    for index, offset in enumerate(offsets):
        candidates = list(boundary_lines(copper.buffer(offset, quad_segs=16)))
        selected = []
        for path in candidates:
            if len(path) < 2:
                continue
            serialized = [(float(f'{x-origin[0]:.4f}')+origin[0], float(f'{y-origin[1]:.4f}')+origin[1]) for x,y in path]
            line = LineString(serialized)
            measured = copper.distance(line)
            if measured < radius + clearance - .0001:
                required = radius + clearance
                raise ValueError(f'Isolation pass {index + 1} offset {offset:.4f} mm: serialized contour '
                                 f'copper clearance {measured:.4f} mm below required {required:.4f} mm; '
                                 f'shortfall {required-measured:.4f} mm. A full-footprint safe segment and '
                                 'connected entry cannot be certified; reduce cutter diameter/clearance or '
                                 'adjust the radial step. No partial job was published.')
            sweep = line.buffer(radius, quad_segs=16).intersection(board)
            # Never silently discard an explicitly requested contour. Even a
            # redundant contour is a requested cutting pass, not an omission.
            selected.append(path)
        sweep = unary_union(serialized_sweep_units(selected, radius, origin)).intersection(board)
        residual = sweep if previous is None else sweep.difference(previous)
        audit.append(dict(offset_mm=offset, path_count=len(selected), fresh_area_mm2=residual.area))
        paths.extend(selected)
        previous = sweep if previous is None else previous.union(sweep)
    # Explicit spring passes alone may recut stock; no implied extra passes.
    finish = list(boundary_lines(copper.buffer(radius + clearance + .001, quad_segs=16)))
    for _ in range(repeats):
        paths.extend(finish)
    emitted = unary_union(serialized_sweep_units(paths, radius, origin)).intersection(board)
    required = unary_union([
        unary_union([LineString(path).buffer(radius, quad_segs=16) for path in boundary_lines(copper.buffer(offset, quad_segs=16))]).intersection(board)
        for offset in offsets])
    missing = required.difference(emitted)
    if missing.area > 2e-4:
        raise ValueError(f'Isolation serialized sweep leaves {missing.area:.6f} mm2 of requested contour footprint')
    return paths, audit


def staged_isolation_paths(copper, rough_diameter, fine_diameter, tolerance=0, clearance=0):
    """Assign fine contours only to gaps blocked for the rough cutter."""
    if not 0 < fine_diameter < rough_diameter:
        raise ValueError('Fine diameter must be smaller than rough diameter')
    if tolerance < 0 or not math.isfinite(tolerance):
        raise ValueError('Staged diameter tolerance must be finite and nonnegative')
    rough, blocked = isolation_geometry(copper, rough_diameter, tolerance, clearance)
    fine, _ = isolation_geometry(copper, fine_diameter, tolerance, clearance)
    parts = list(copper.geoms) if copper.geom_type == 'MultiPolygon' else [copper]
    radius = (rough_diameter + tolerance) / 2 + clearance
    blocked_regions = unary_union([parts[p['copper_islands'][0]].buffer(radius).intersection(
        parts[p['copper_islands'][1]].buffer(radius)).buffer(radius) for p in blocked]) if blocked else Polygon()
    fine_lines = []
    if not blocked_regions.is_empty:
        for path in boundary_lines(fine):
            line = LineString(path).intersection(blocked_regions.buffer(1e-5))
            if line.geom_type == 'LineString':
                fine_lines.append(list(line.coords))
            elif hasattr(line, 'geoms'):
                fine_lines.extend(list(piece.coords) for piece in line.geoms if piece.geom_type == 'LineString')
    return {'rough': {'tool_diameter_mm': rough_diameter, 'paths': list(boundary_lines(rough)),
                      'blocked_gaps': blocked},
            'fine': {'tool_diameter_mm': fine_diameter, 'paths': fine_lines, 'blocked_gaps': []}}


def serialized_sweep_units(paths, radius, origin):
    """Independent, ordered cutter footprints; union remains coordinator-owned.

    Geometry is constructed locally per unit. Workers must not share GEOS objects.
    """
    cuts = []
    for path in paths:
        if len(path) < 2:
            continue
        points = [tuple(float(f'{v-origin[i]:.4f}') + origin[i]
                        for i, v in enumerate(point)) for point in path]
        cuts.append(Point(points[0]).buffer(radius))
        cuts.extend((Point(b) if a == b else LineString([a, b])).buffer(radius)
                    for a, b in zip(points, points[1:]))
    return cuts


def write_staged_isolation(stages, out, board, copper, origin, safe_z, cut_z, feed, plunge, rpm,
                           rough_plungeable=False, fine_plungeable=False, tolerance=0, progress=None,
                           draft_callback=None, draft_interval=16, candidate_callback=None, finish_feed=None,
                           fine_optimizer_max_contour_points=None):
    """Write independent review jobs only after both tool entries validate."""
    def report(phase, done, total):
        if progress is not None:
            progress.update('staged_geometry_' + phase, done, total)
    import tempfile
    import os
    if not math.isfinite(tolerance) or tolerance < 0:
        raise ValueError('Staged diameter tolerance must be finite and nonnegative')
    if finish_feed is not None and (not math.isfinite(finish_feed) or not 1 <= finish_feed <= 750):
        raise ValueError('Fine-stage feed must be finite and between 1 and 750 mm/min')
    point_limit = (FINE_OPT_MAX_CONTOUR_POINTS if fine_optimizer_max_contour_points is None
                   else fine_optimizer_max_contour_points)
    if type(point_limit) is not int or not 3 <= point_limit <= 1024:
        raise ValueError('Fine contour point limit must be an integer between 3 and 1024')
    # Reconnect clipped residual fragments through the actual fine-envelope
    # boundary. Each connected contour must itself have an exterior entry;
    # never grant an interior pocket access merely because another path does.
    rough_stage, fine_stage = stages['rough'], stages['fine']
    rough_radius = (rough_stage['tool_diameter_mm'] + tolerance) / 2
    fine_radius = (fine_stage['tool_diameter_mm'] + tolerance) / 2
    # Trace the union, then remove every portion of its boundary inside the
    # actual cutter-centre obstacle. Polygonal buffer chords and neighbouring
    # islands can otherwise make even the union boundary unsafe.
    guard = .001
    forbidden = copper.buffer(rough_radius + guard, quad_segs=32)
    rough_paths = []
    last_draft_time = time.monotonic()
    last_draft_unit = 0
    def emit_draft(stage, paths):
        if draft_callback is not None:
            draft_callback(stage, tuple(tuple(tuple(point) for point in path) for path in paths))
    contours = list(boundary_lines(copper.buffer(rough_radius + 2*guard, quad_segs=32)))
    report('contours', 0, len(contours))
    for contour_index, contour in enumerate(contours, 1):
        clipped = LineString(contour).difference(forbidden)
        pieces = [clipped] if clipped.geom_type == 'LineString' else getattr(clipped, 'geoms', ())
        for piece in pieces:
            if piece.geom_type == 'LineString' and piece.length > 1e-6:
                coords = list(piece.coords)
                # Closed rings stay closed; open fragments are independent cuts,
                # never joined across forbidden copper by a feed move.
                rough_paths.append(coords)
        report('contours', contour_index, len(contours))
        if (draft_callback is not None and
                (contour_index - last_draft_unit >= draft_interval or
                 time.monotonic() - last_draft_time >= 1 or contour_index == len(contours))):
            emit_draft('rough', rough_paths)
            last_draft_unit, last_draft_time = contour_index, time.monotonic()
    rough_stage = dict(rough_stage, paths=rough_paths)
    # Fail before any NC is committed, including for plunge-capable tools.
    # The 4-decimal NC serialization can move a nominally safe centerline.
    segments = sum(max(0, len(path)-1) for path in rough_stage['paths'])
    checked = 0
    report('clearance', 0, segments)
    for path in rough_stage['paths']:
        for a, b in zip(path, path[1:]):
            qa = tuple(round(v - origin[i], 4) + origin[i] for i, v in enumerate(a))
            qb = tuple(round(v - origin[i], 4) + origin[i] for i, v in enumerate(b))
            if copper.distance(LineString([qa, qb])) < rough_radius - 1e-4:
                raise ValueError(f'Rough isolation intersects copper cutter clearance: {qa} -> {qb}')
            checked += 1
            report('clearance', checked, segments)
    def serialized_sweep(paths, radius):
        # Match the four-decimal centre coordinates that gcode_paths writes.
        return unary_union(serialized_sweep_units(paths, radius, origin))

    # Rough paths and origin are fixed for this invocation. Cache by exact
    # radius only; GEOS geometry is never mutated and union order is unchanged.
    rough_sweeps = {}
    def rough_serialized_sweep(radius):
        if radius not in rough_sweeps:
            rough_sweeps[radius] = serialized_sweep(rough_stage['paths'], radius)
        return rough_sweeps[radius]

    report('sweep', 0, 2)
    rough_sweep = rough_serialized_sweep(rough_radius)
    report('sweep', 1, 2)
    residual = unary_union([LineString(p).buffer(fine_radius) for p in fine_stage['paths'] if len(p) > 1]).difference(rough_sweep)
    report('sweep', 2, 2)
    if not residual.is_empty and residual.area > 1e-7:
        fine_envelope = copper.buffer(fine_radius + .0002, quad_segs=16)
        candidates = list(boundary_lines(fine_envelope))
        selected = []
        last_draft_unit, last_draft_time = 0, time.monotonic()
        last_candidate_time = time.monotonic()
        last_candidate_unit = 0
        report('candidates', 0, len(candidates))
        for candidate_index, path in enumerate(candidates, 1):
            if candidate_callback is not None and (candidate_index == 1 or
                    candidate_index - last_candidate_unit >= max(1, draft_interval) or
                    time.monotonic() - last_candidate_time >= 1):
                candidate_callback(dict(active_candidate=dict(geometry=path, status='provisional_access_check'),
                                        checked_candidate=None, attempted=candidate_index - 1, total=len(candidates)))
                last_candidate_unit, last_candidate_time = candidate_index, time.monotonic()
            status = 'prefilter_rejected'
            sweep = LineString(path).buffer(fine_radius)
            if sweep.intersection(residual).area >= 1e-8:
                guaranteed = rough_serialized_sweep(max(0, (rough_stage['tool_diameter_mm'] - tolerance) / 2))
                entry_clearance = guaranteed.buffer(-fine_radius - guard)
                exterior = lambda p: not board.buffer(fine_radius + .01).covers(Point(p))
                interior = lambda p: entry_clearance.covers(Point(tuple(float(f'{v-origin[i]:.4f}') + origin[i] for i, v in enumerate(p))))
                if any(exterior(p) or interior(p) for p in path):
                    if path[0] != path[-1] and not (exterior(path[0]) or interior(path[0])):
                        path = list(reversed(path))
                    if path[0] == path[-1] or exterior(path[0]) or interior(path[0]):
                        selected.append(path)
                        status = 'entry_prefilter_passed'
                    else:
                        status = 'entry_prefilter_rejected'
                else:
                    status = 'entry_prefilter_rejected'
            if candidate_callback is not None and (candidate_index == last_candidate_unit or candidate_index == len(candidates)):
                candidate_callback(dict(active_candidate=None,
                                        checked_candidate=dict(geometry=path, status=status),
                                        attempted=candidate_index, total=len(candidates)))
            report('candidates', candidate_index, len(candidates))
            if (draft_callback is not None and
                    (candidate_index - last_draft_unit >= draft_interval or
                     time.monotonic() - last_draft_time >= 1 or candidate_index == len(candidates))):
                emit_draft('fine', selected)
                last_draft_unit, last_draft_time = candidate_index, time.monotonic()
        # Shorten each exterior-entered ring to a contiguous arc. Only remove
        # segments whose serialized cutter sweep is redundant against the rough
        # sweep and all other selected arcs; never turn a missing region into an
        # omission merely to improve path length.
        baseline_omitted = residual.difference(serialized_sweep(selected, fine_radius))
        arcs = list(selected)
        optimizer = dict(skipped_reason=None, attempted_candidates=0)
        optimizer_deadline = time.monotonic() + FINE_OPT_DEADLINE_SECONDS
        stock_exclusion = board.buffer(fine_radius + .01)
        # Tiny contours can exhaust the global budget before reaching the
        # useful off-stock entry. Keep dense-board work bounded globally.
        candidate_budget = (min(256, sum(2 * max(0, len(r) - 1) for r in arcs))
                            if sum(len(r) - 1 for r in arcs) <= 256
                            else FINE_OPT_MAX_ARC_CANDIDATES)
        for index, ring in enumerate(arcs):
            if time.monotonic() >= optimizer_deadline:
                optimizer['skipped_reason'] = 'cpu_deadline'
                break
            if len(ring) < 4 or ring[0] != ring[-1]:
                continue
            if len(ring) - 1 > point_limit:
                optimizer['skipped_reason'] = 'contour_point_budget'
                continue
            vertices = ring[:-1]
            exterior = [i for i, p in enumerate(vertices)
                        if not stock_exclusion.covers(Point(p)) or entry_clearance.covers(Point(
                            tuple(float(f'{v-origin[k]:.4f}') + origin[k] for k, v in enumerate(p))))]
            if not exterior:
                continue
            best = ring
            best_length = LineString(ring).length
            # The entry must be off stock; allow either direction around the ring.
            # Prefix sweeps give a geometric (not arbitrary-length) lower bound:
            # the first prefix that preserves the full residual is admissible.
            other_sweep = serialized_sweep(arcs[:index] + arcs[index+1:], fine_radius)
            required = residual.difference(other_sweep).difference(baseline_omitted)
            for start in exterior:
                for direction in (1, -1):
                    if optimizer['attempted_candidates'] >= candidate_budget:
                        optimizer['skipped_reason'] = 'arc_candidate_budget'
                        break
                    if time.monotonic() >= optimizer_deadline:
                        optimizer['skipped_reason'] = 'cpu_deadline'
                        break
                    optimizer['attempted_candidates'] += 1
                    ordered = [vertices[(start + direction*j) % len(vertices)]
                               for j in range(len(vertices) + 1)]
                    # Prefix coverage is monotone: binary-search the first
                    # admissible end, rather than unioning every trial path.
                    low, high = 1, len(vertices)
                    while low < high:
                        if time.monotonic() >= optimizer_deadline:
                            optimizer['skipped_reason'] = 'cpu_deadline'
                            break
                        mid = (low + high) // 2
                        candidate = ordered[:mid + 1]
                        missing = required.difference(serialized_sweep([candidate], fine_radius))
                        if missing.area <= 1e-8:
                            high = mid
                        else:
                            low = mid + 1
                    if optimizer['skipped_reason'] == 'cpu_deadline':
                        break
                    candidate = ordered[:low + 1]
                    length = LineString(candidate).length
                    if length < best_length and required.difference(serialized_sweep([candidate], fine_radius)).area <= 1e-8:
                        best, best_length = candidate, length
                if optimizer['skipped_reason'] in ('cpu_deadline', 'arc_candidate_budget'):
                    break
            arcs[index] = best
            if optimizer['skipped_reason'] in ('cpu_deadline', 'arc_candidate_budget'):
                break
        # The optimizer's entry predicate is only a prefilter. Recheck each
        # serialized candidate with the same entry gate used by the NC writer;
        # one inaccessible contour must not invalidate independently safe cuts.
        if not fine_plungeable:
            certified = []
            guaranteed_entry = rough_serialized_sweep(
                max(0, (rough_stage['tool_diameter_mm'] - tolerance) / 2))
            for arc in arcs:
                entry = next((i for i, p in enumerate(arc[:-1])
                              if not board.buffer(fine_radius + .01).covers(Point(p))
                              and copper.distance(Point(p)) >= fine_radius - 1e-6), None)
                if entry is None:
                    entry = next((i for i, p in enumerate(arc[:-1])
                                  if guaranteed_entry.covers(
                                      Point(tuple(float(f'{v-origin[k]:.4f}') + origin[k] for k, v in enumerate(p)))
                                      .buffer(fine_radius + guard, quad_segs=32).intersection(board))), None)
                if entry is not None and (arc[0] == arc[-1] or entry == 0):
                    certified.append(arc)
            arcs = certified
        omitted = residual.difference(serialized_sweep(arcs, fine_radius))
        if omitted.difference(baseline_omitted).area > 1e-8 and fine_plungeable:
            raise ValueError('Fine contour shortening lost residual coverage')
        fine_stage = dict(fine_stage, paths=arcs)
        emit_draft('fine', arcs)
        if candidate_callback is not None:
            candidate_callback(dict(active_candidate=None, checked_candidate=None,
                                    attempted=len(candidates), total=len(candidates)))
    else:
        omitted = Polygon()
        fine_stage = dict(fine_stage, paths=[])
        optimizer = dict(skipped_reason='no_residual', attempted_candidates=0)
    omitted_regions = []
    for part in (omitted.geoms if hasattr(omitted, 'geoms') else [omitted]):
        polygons = (part.geoms if hasattr(part, 'geoms') else [part])
        for polygon in polygons:
            if polygon.geom_type != 'Polygon' or polygon.area <= 0:
                continue
            center = polygon.representative_point()
            omitted_regions.append(dict(geometry_wkb_hex=polygon.wkb_hex,
                                        area_mm2=polygon.area, bounds_mm=list(polygon.bounds),
                                        x_mm=center.x, y_mm=center.y,
                                        radius_mm=max(polygon.bounds[2] - polygon.bounds[0],
                                                      polygon.bounds[3] - polygon.bounds[1]) / 2,
                                        side='top', reason='no_verified_exterior_entry'))
    rough_guaranteed = rough_serialized_sweep(
        max(0, (rough_stage['tool_diameter_mm'] - tolerance) / 2))
    stages = dict(stages, rough=rough_stage, fine=fine_stage)
    out = Path(out)
    descriptors = []
    with tempfile.TemporaryDirectory() as directory:
        temporary = Path(directory)
        for name, plungeable in [('rough', rough_plungeable), ('fine', fine_plungeable)]:
            report('nc', len(descriptors), 2)
            stage = stages[name]
            filename = f'top_isolation_{name}_REVIEW.nc'
            diameter = stage['tool_diameter_mm']
            count = gcode_paths(stage['paths'], temporary / filename, f'TOP ISOLATION {name.upper()}',
                                safe_z, cut_z, feed if name == 'rough' or finish_feed is None else finish_feed,
                                plunge, rpm, origin, plungeable=plungeable,
                                board=board, copper=copper, cutter_radius=(diameter+tolerance)/2,
                                cleared_stock=rough_guaranteed if name == 'fine' else None)
            text = (temporary / filename).read_text()
            (temporary / filename).write_text(f'(TOOL {name} DIAMETER {diameter:.3f} mm - REVIEW ONLY)\n' + text)
            descriptors.append(dict(tool_id=name, tool_diameter_mm=diameter, nc_file=filename,
                                    path_count=count, path_ownership='rough envelope' if name == 'rough' else 'blocked rough gaps only',
                                    plungeable=plungeable))
            report('nc', len(descriptors), 2)
        checkpoint = 'manual_toolchange_checkpoint_REVIEW.nc'
        (temporary / checkpoint).write_text('\n'.join(['(REVIEW ONLY - STOP AND CONFIRM TOOL CHANGE, OFFSET AND Z ZERO)',
            'G21 G90 G94', f'G0 Z{safe_z:.3f}', 'M5', 'M0', 'M2']) + '\n')
        out.mkdir(parents=True, exist_ok=True)
        for item in descriptors:
            os.replace(temporary / item['nc_file'], out / item['nc_file'])
        os.replace(temporary / checkpoint, out / checkpoint)
    return dict(stages=descriptors, omitted_residuals=omitted_regions, fine_optimizer=optimizer,
                checkpoint=checkpoint, automatic_resume=False,
                operator_confirmation_required=True, tool_offset_probe_verified=False,
                staged_order=[descriptors[0]['nc_file'], checkpoint, 'MANUAL TOOL CHANGE AND Z ZERO VERIFICATION',
                              descriptors[1]['nc_file']])


def write_multistage_isolation(copper, diameters, out, board, origin, safe_z, cut_z,
                               feed, plunge, rpm, *, tolerance=0, sides=None):
    """Generate bounded, independent review jobs; never certify interior entry.

    `sides` maps side names to copper geometries. Bottom coordinates are reflected
    about the board bounds before planning; every side starts with its own T1.
    """
    import tempfile
    import os
    diameters = tuple(diameters)
    if not 2 <= len(diameters) <= 5 or any(
            not math.isfinite(d) or d <= 0 for d in diameters) or any(
            a <= b for a, b in zip(diameters, diameters[1:])):
        raise ValueError('Expected 2–5 strictly descending finite tool diameters')
    if not math.isfinite(tolerance) or tolerance < 0:
        raise ValueError('Invalid diameter tolerance')
    side_copper = sides if sides is not None else {'top': copper}
    if not side_copper or set(side_copper) - {'top', 'bottom'}:
        raise ValueError('Only top and bottom sides are supported')
    from shapely.affinity import scale
    out = Path(out)
    descriptors, omitted, order = [], [], []
    with tempfile.TemporaryDirectory() as directory:
        temporary = Path(directory)
        for side in ('top', 'bottom'):
            if side not in side_copper:
                continue
            shape = side_copper[side]
            if side == 'bottom':
                shape = scale(shape, xfact=-1, origin=((board.bounds[0]+board.bounds[2])/2, 0))
            previous_sweeps = []
            if order:
                flip = 'manual_flip_checkpoint_REVIEW.nc'
                (temporary / flip).write_text('(STOP - FLIP AND REGISTER BOARD; RESET TO T1)\nG21 G90 G94\nM5\nM0\nM2\n')
                order.extend([flip, 'MANUAL FLIP AND REGISTRATION; RESET TO T1'])
            for index, diameter in enumerate(diameters, 1):
                isolation_geometry(shape, diameter, tolerance)
                radius = (diameter + tolerance)/2
                # Conservative exterior-entry gate: inaccessible contours remain
                # explicit omissions, not imagined paths through uncleared stock.
                candidates = list(boundary_lines(shape.buffer(radius + .02, quad_segs=32)))
                required = unary_union([LineString(p).buffer(radius) for p in candidates if len(p)>1])
                if previous_sweeps:
                    required = required.difference(unary_union(previous_sweeps))
                paths = []
                stranded_tail = False
                cleared = unary_union(previous_sweeps) if previous_sweeps else None
                for path in candidates:
                    if len(path) < 2 or LineString(path).buffer(radius).intersection(required).area <= 1e-8:
                        continue
                    exterior = lambda p: not board.buffer(radius + .01).covers(Point(p))
                    entries = [i for i, p in enumerate(path[:-1]) if exterior(p)]
                    if not entries:
                        continue
                    if path[0] == path[-1]:
                        i = entries[0]
                        path = path[i:-1] + path[:i+1]
                    elif not exterior(path[0]):
                        continue
                    if cleared is None:
                        paths.append(path)
                        continue
                    prefix = [path[0]]
                    for segment_index, (a, b) in enumerate(zip(path, path[1:])):
                        if LineString([a, b]).buffer(radius).difference(cleared).area <= 1e-8:
                            stranded_tail |= any(
                                LineString([u, v]).buffer(radius).difference(cleared).area > 1e-8
                                for u, v in zip(path[segment_index+1:], path[segment_index+2:]))
                            break
                        prefix.append(b)
                    if len(prefix) > 1:
                        paths.append(prefix)
                name = f'{side}_isolation_T{index}_REVIEW.nc'
                count = gcode_paths(paths, temporary / name, f'{side.upper()} ISOLATION T{index}',
                                    safe_z, cut_z, feed, plunge, rpm, origin,
                                    board=board, copper=shape, cutter_radius=radius)
                (temporary / name).write_text(
                    f'(T{index} DIAMETER {diameter:.3f} mm - REVIEW ONLY)\n' +
                    (temporary / name).read_text())
                sweep = unary_union(serialized_sweep_units(paths, max(0, (diameter-tolerance)/2), origin))
                previous_sweeps.append(sweep)
                missing = required.difference(unary_union(serialized_sweep_units(paths, radius, origin)))
                if missing.area > 1e-8:
                    omitted.append(dict(side=side, tool_id=f'T{index}',
                                        reason=('stranded_after_redundant_segment' if stranded_tail
                                                else 'no_verified_exterior_entry'),
                                        geometry_wkb_hex=missing.wkb_hex, area_mm2=missing.area))
                descriptors.append(dict(side=side, tool_id=f'T{index}', tool_diameter_mm=diameter,
                                        nc_file=name, path_count=count, plungeable=False))
                if index > 1:
                    checkpoint = f'{side}_manual_T{index}_checkpoint_REVIEW.nc'
                    (temporary / checkpoint).write_text('(STOP - VERIFY TOOL, OFFSET AND Z ZERO)\nG21 G90 G94\n'
                                                        f'G0 Z{safe_z:.3f}\nM5\nM0\nM2\n')
                    order.extend([checkpoint, 'MANUAL TOOL CHANGE AND Z ZERO VERIFICATION'])
                order.append(name)
        out.mkdir(parents=True, exist_ok=True)
        for item in temporary.iterdir():
            os.replace(item, out / item.name)
    return dict(stages=descriptors, omitted_residuals=omitted, staged_order=order,
                automatic_resume=False, operator_confirmation_required=True,
                tool_offset_probe_verified=False)

def boundary_lines(geom):
    if geom.is_empty:
        return
    if geom.geom_type == 'Polygon':
        yield list(geom.exterior.coords)
        for hole in geom.interiors:
            yield list(hole.coords)
    elif hasattr(geom, 'geoms'):
        for part in geom.geoms:
            yield from boundary_lines(part)


def flip_bottom_paths(paths, outline_bbox):
    """Mirror design X about the outline centre for a physical Y-axis flip.

    The bottom board is viewed copper-up after turning over about the Y axis.
    Datum is the same two registered tooling pins; translation/re-zero is still
    operator responsibility and cannot be inferred from Gerber coordinates.
    """
    (xmin, ymin), (xmax, ymax) = outline_bbox
    if not all(math.isfinite(v) for v in (xmin, ymin, xmax, ymax)) or xmax <= xmin or ymax <= ymin:
        raise ValueError('Invalid outline for bottom registration')
    return [[(xmin + xmax - x, y) for x, y in path] for path in paths]


def insert_spindle_dwell(lines, seconds):
    """Insert a bounded GRBL G4 dwell after each exact spindle-start line.

    This is a timed command, NOT confirmation that the spindle reached speed.
    """
    if not math.isfinite(seconds) or not 0 <= seconds <= 15:
        raise ValueError('Spindle dwell must be 0–15 seconds')
    if seconds == 0:
        return lines
    result = []
    for line in lines:
        if line.startswith('M3') and not re.fullmatch(r'M3 S[0-9]+', line):
            raise ValueError('Unrecognized spindle start grammar')
        result.append(line)
        if re.fullmatch(r'M3 S[0-9]+', line):
            result.append(f'G4 P{seconds:.3f}')
    return result


def gcode_header(title, safe_z):
    return [f'({title} - REVIEW ONLY)', '(Verify stock origin, fixture, Z, tool, feeds and spindle)',
            'G21 G90 G94', 'G17', 'M5', f'G0 Z{safe_z:.3f}']


def gcode_footer(safe_z):
    return [f'G0 Z{safe_z:.3f}', 'M5', 'M2']


def gcode_paths(paths, out, title, safe_z, cut_z, feed, plunge, rpm, origin, plungeable=False,
                board=None, copper=None, cutter_radius=None, cleared_stock=None,
                travel_segments=None):
    def rounded(point):
        return tuple(float(f'{v-origin[i]:.4f}') + origin[i] for i, v in enumerate(point))

    def cleared(a, b):
        if cleared_stock is None or board is None or cutter_radius is None:
            return False
        footprint = LineString([rounded(a), rounded(b)]).buffer(cutter_radius + .001, quad_segs=32)
        # Allow the cutter to enter from air; only material inside stock must
        # already be removed, with a small tolerance for polygonal buffer error.
        return cleared_stock.covers(footprint.intersection(board))

    def cleared_entry(point):
        if cleared_stock is None or cutter_radius is None or board is None:
            return False
        footprint = Point(rounded(point)).buffer(cutter_radius + .001, quad_segs=32)
        return cleared_stock.covers(footprint.intersection(board))

    if travel_segments is not None:
        for i, j in travel_segments:
            if not cleared(paths[i][j], paths[i][j+1]):
                raise ValueError('Unverified cleared travel footprint')
    entries = []
    if not plungeable:
        if board is None or copper is None or cutter_radius is None or cutter_radius <= 0:
            raise ValueError('Non-plungeable mill: no verified obstacle-free side entry')
        # Only certify contours which themselves cross the board edge. Retract and
        # re-enter for every contour; an interior island cannot inherit access.
        forbidden = copper.buffer(cutter_radius, quad_segs=16)
        for path in paths:
            if len(path) < 2:
                entries.append(path)
                continue
            entry = next((i for i, (x, y) in enumerate(path[:-1])
                          if not board.buffer(cutter_radius + .01).covers(Point(x, y))
                          and copper.distance(Point(x, y)) >= cutter_radius - 1e-6), None)
            # A locally cleared pocket does not prove a connected approach from
            # off-stock. Until that complete route is serialized and audited,
            # only permit an exterior entry for non-plungeable cutters.
            if entry is None:
                raise ValueError('Non-plungeable mill: contour has no verified exterior side entry or cleared entry')
            # Closed contours can start at the exterior vertex without changing geometry.
            if path[0] == path[-1]:
                rotated = path[entry:-1] + path[:entry + 1]
            elif entry == 0:
                rotated = path
            else:
                raise ValueError('Non-plungeable mill: open contour lacks exterior start')
            if any(copper.distance(LineString([a, b])) < cutter_radius - 1e-4
                   for a, b in zip(rotated, rotated[1:])):
                raise ValueError('Non-plungeable mill: contour intersects copper cutter clearance')
            entries.append(rotated)
        paths = entries
    lines = gcode_header(title, safe_z)
    count = 0
    for path in paths:
        if len(path) < 2:
            continue
        count += 1
        x, y = path[0]
        # XY rapid occurs only at safe Z. Interior descent is permitted solely
        # when the entire serialized cutter footprint is rough-cleared.
        lines.append(f'G0 X{x-origin[0]:.4f} Y{y-origin[1]:.4f}')
        if not plungeable and cleared_entry(path[0]):
            lines.append(f'G1 Z{cut_z:.3f} F{plunge:.1f} (CLEARED TRAVEL)')
        else:
            lines.extend([f'M3 S{rpm}', f'G1 Z{cut_z:.3f} F{plunge:.1f}'])
        for j, (x, y) in enumerate(path[1:]):
            transit = ((count-1, j) in travel_segments if travel_segments is not None
                       else cleared_stock is not None and cleared(path[j], (x, y)))
            if transit:
                lines.append('M5 (CLEARED TRAVEL)')
            else:
                if cleared_stock is not None:
                    lines.append(f'M3 S{rpm}')
            lines.append(f'G1 X{x-origin[0]:.4f} Y{y-origin[1]:.4f} F{feed:.1f}' +
                         (' (CLEARED TRAVEL)' if transit else ''))
        lines += [f'G0 Z{safe_z:.3f}', 'M5']
    lines += gcode_footer(safe_z)
    out.write_text('\n'.join(lines) + '\n', encoding='ascii')
    return count


def outline_contour(outline):
    """Reconstruct one closed, non-branching board contour from Gerber strokes (mm)."""
    edges = []
    for obj in outline.objects:
        if type(obj).__name__ != 'Line':
            raise ValueError('Unsupported outline segment; tabs require straight closed contour')
        edges.append(((obj.x1, obj.y1), (obj.x2, obj.y2)))
    if len(edges) < 3:
        raise ValueError('Outline must be a closed contour')
    first_edge = edges.pop(0)
    # Keep endpoints rather than bounding-box edges: the Gerber stroke is the contour datum.
    contour = [first_edge[0], first_edge[1]]
    while edges:
        matches = [(i, b if math.dist(a, contour[-1]) < 1e-5 else a)
                   for i, (a, b) in enumerate(edges)
                   if min(math.dist(a, contour[-1]), math.dist(b, contour[-1])) < 1e-5]
        if len(matches) != 1:
            raise ValueError('Outline is disconnected or branching')
        i, endpoint = matches[0]
        edges.pop(i)
        contour.append(endpoint)
    if math.dist(contour[0], contour[-1]) >= 1e-5 or len(contour) < 4:
        raise ValueError('Outline must be closed')
    contour[-1] = contour[0]
    return contour


def write_outline_tabs(contour, out, tab_count, tab_width, safe_z, cut_z, feed, plunge, rpm, origin,
                       pass_depth_mm=None, ramp_angle_deg=0):
    """Cut only contour intervals outside full-depth uncut tab bridges; never ramp Z."""
    if (not isinstance(tab_count, int) or not 0 <= tab_count <= 24 or
            not math.isfinite(tab_width) or not 0.1 <= tab_width <= 20):
        raise ValueError('Invalid outline tab count or width')
    if pass_depth_mm is not None and (not math.isfinite(pass_depth_mm) or not .02 <= pass_depth_mm <= 1):
        raise ValueError('Outline pass depth must be 0.02–1 mm')
    if not math.isfinite(ramp_angle_deg) or not 0 <= ramp_angle_deg <= 5:
        raise ValueError('Ramp angle must be 0–5 degrees')
    if ramp_angle_deg:
        raise ValueError('Ramp requires certified swept entry and serialized XYZ audit; no certified entry available')
    if len(contour) < 4 or math.dist(contour[0], contour[-1]) > 1e-5:
        raise ValueError('Outline contour must be closed')
    lengths = [math.dist(a, b) for a, b in zip(contour, contour[1:])]
    if min(lengths) < 1e-5:
        raise ValueError('Degenerate outline segment')
    perimeter = sum(lengths)
    # Distribute tabs by arclength, shifting each nominal location to the nearest
    # straight side interior. A tool-width margin protects every vertex/corner.
    margin = max(tab_width / 2, 0.5)
    bounds = [0.0]
    for length in lengths:
        bounds.append(bounds[-1] + length)
    intervals = []
    if tab_count:
        candidates = []
        for a, b in zip(bounds, bounds[1:]):
            if b-a >= tab_width + 2*margin:
                candidates.append((a + margin + tab_width/2, b - margin - tab_width/2))
        if not candidates:
            raise ValueError('No feasible straight outline side for tabs')
        for i in range(tab_count):
            target = (i + .5) * perimeter / tab_count
            options = [min(max(target, lo), hi) for lo, hi in candidates]
            center = min(options, key=lambda c: abs(c-target))
            interval = (center-tab_width/2, center+tab_width/2)
            if intervals and interval[0] < intervals[-1][1] + margin:
                raise ValueError('Requested outline tabs do not fit without overlap')
            intervals.append(interval)
        if intervals[0][0] + perimeter - intervals[-1][1] < margin:
            raise ValueError('Requested outline tabs overlap across closure')

    def point(distance):
        for i, (a, b) in enumerate(zip(bounds, bounds[1:])):
            if distance <= b + 1e-8:
                ratio = min(1, max(0, (distance-a)/lengths[i]))
                return tuple(contour[i][j] + ratio*(contour[i+1][j]-contour[i][j]) for j in (0, 1))
        return contour[-1]

    cut_intervals = [(a, b) for a, b in zip([0] + [end for _, end in intervals],
                                              [start for start, _ in intervals] + [perimeter]) if b-a > 1e-8]
    lines = gcode_header('BOARD OUTLINE WITH UNCUT HOLD TABS', safe_z)
    lines.append(f'(UNCUT CONTOUR BRIDGES: {tab_count}, WIDTH {tab_width:.4f} MM; NO Z RAMPS)')
    depths = [cut_z] if pass_depth_mm is None else [max(cut_z, -pass_depth_mm * i)
                                                      for i in range(1, math.ceil(-cut_z / pass_depth_mm - 1e-9) + 1)]
    for depth in depths:
      for start, end in cut_intervals:
        x, y = point(start)
        lines += [f'G0 X{x-origin[0]:.4f} Y{y-origin[1]:.4f}', f'M3 S{rpm}',
                  f'G1 Z{depth:.3f} F{plunge:.1f}']
        stops = [b for b in bounds[1:-1] if start + 1e-8 < b < end - 1e-8] + [end]
        for stop in stops:
            x, y = point(stop)
            lines.append(f'G1 X{x-origin[0]:.4f} Y{y-origin[1]:.4f} F{feed:.1f}')
        lines += [f'G0 Z{safe_z:.3f}', 'M5']
    lines += gcode_footer(safe_z)
    out.write_text('\n'.join(lines) + '\n', encoding='ascii')
    return intervals


def drill_jobs(drills, out, origin, safe_z, cut_z, plunge, rpm, peck_depth_mm: float = 0.0,
               retract_above_surface_mm=None):
    if not math.isfinite(peck_depth_mm) or (peck_depth_mm != 0 and not 0.001 <= peck_depth_mm <= 2):
        raise ValueError('Drill peck depth must be 0 or 0.001–2 mm')
    if retract_above_surface_mm is not None and (not math.isfinite(retract_above_surface_mm)
            or not 0.5 <= retract_above_surface_mm <= 10 or retract_above_surface_mm < safe_z
            or peck_depth_mm == 0):
        raise ValueError('Drill retract requires peck and height 0.5–10 mm at least safe Z')
    groups = {}
    seen = set()
    for file in drills:
        e = ExcellonFile.open(file)
        for d in e.drills():
            diameter = round(d.aperture.diameter, 4)
            key = (round(d.x,4), round(d.y,4), diameter)
            if key in seen:
                continue  # Common CAM exports duplicate via holes in the PTH file.
            seen.add(key)
            groups.setdefault(diameter, []).append((d.x, d.y))
    summary = {}
    for diameter, positions in sorted(groups.items()):
        lines = gcode_header(f'DRILL {diameter:.4f}mm', safe_z)
        lines += [f'(CHANGE TO {diameter:.4f}mm DRILL; DO NOT COMBINE JOBS)']
        for x, y in positions:
            lines += [f'G0 X{x-origin[0]:.4f} Y{y-origin[1]:.4f}', f'M3 S{rpm}']
            if peck_depth_mm:
                # Retract fully between pecks; never traverse XY inside the hole.
                steps = math.ceil(-cut_z / peck_depth_mm)
                for index in range(1, steps + 1):
                    depth = max(cut_z, -index * peck_depth_mm)
                    retract = (retract_above_surface_mm if retract_above_surface_mm is not None
                               and index < steps else safe_z)
                    lines += [f'G1 Z{depth:.3f} F{plunge:.1f}', f'G0 Z{retract:.3f}']
                lines += ['M5']
            else:
                lines += [f'G1 Z{cut_z:.3f} F{plunge:.1f}', f'G0 Z{safe_z:.3f}', 'M5']
        lines += gcode_footer(safe_z)
        name = f'drill_{diameter:.4f}mm.nc'
        (out/name).write_text('\n'.join(lines)+'\n', encoding='ascii')
        summary[name] = len(positions)
    return summary


def mask_image(file, outline_bbox, out, margin_mm, flip_x, flip_y, exposure_s, uv_power,
               uv_pad_clearance_mm=0):
    ((xmin, ymin), (xmax, ymax)) = outline_bbox
    if not math.isfinite(uv_pad_clearance_mm) or not 0 <= uv_pad_clearance_mm <= 2:
        raise ValueError('UV pad clearance must be finite and between 0 and 2 mm')
    if any(not math.isfinite(v) for v in (xmin, ymin, xmax, ymax, margin_mm)) or margin_mm < 0:
        raise ValueError('Invalid board dimensions or margin')
    # Pixel geometry: nominal 35um pitch; validate actual LCD scale with a coupon.
    pitch = 0.035
    width, height = 3840, 2400
    board_w, board_h = xmax-xmin, ymax-ymin
    if board_w <= 0 or board_h <= 0 or round(board_w/pitch) < 1 or round(board_h/pitch) < 1:
        raise ValueError('Invalid board dimensions')
    if uv_pad_clearance_mm > margin_mm:
        raise ValueError('UV pad clearance exceeds available board margin')
    if board_w + 2*margin_mm > width*pitch or board_h + 2*margin_mm > height*pitch:
        raise ValueError('Board does not fit 3840x2400 at nominal 35um pitch')
    svg = str(file.to_svg(force_bounds=((xmin,ymin),(xmax,ymax)), fg='white', bg='black'))
    w = round(board_w/pitch)
    h = round(board_h/pitch)
    # resvg expects a concrete pixel size; preserve Gerber viewBox geometry.
    svg = re.sub(r'(<svg\b[^>]*?)\bwidth="[^"]+"', rf'\g<1>width="{w}px"', svg, count=1)
    svg = re.sub(r'(<svg\b[^>]*?)\bheight="[^"]+"', rf'\g<1>height="{h}px"', svg, count=1)
    rendered = Image.open(io.BytesIO(resvg_py.svg_to_bytes(svg_string=svg))).convert('L')
    # Gerber mask features are openings (pads): invert for negative-working photoimageable mask.
    # UV-cure-only lacquer is not guaranteed to develop; this is a pattern, not a recipe.
    rendered = ImageOps.invert(rendered)
    if uv_pad_clearance_mm:
        # Black is the pad opening. Expand it by the physical radial clearance,
        # using a padded image so openings touching the board edge are not clipped.
        radius = math.ceil(uv_pad_clearance_mm / pitch)
        padded = Image.new('L', (w + 2*radius, h + 2*radius), 255)
        padded.paste(rendered, (radius, radius))
        rendered = padded.filter(ImageFilter.MinFilter(2*radius + 1))
    if flip_x:
        rendered = ImageOps.mirror(rendered)
    if flip_y:
        rendered = ImageOps.flip(rendered)
    canvas = Image.new('L', (width,height), 0)
    ox, oy = (width-w)//2, (height-h)//2
    canvas.paste(rendered, (ox - (radius if uv_pad_clearance_mm else 0),
                            oy - (radius if uv_pad_clearance_mm else 0)))
    canvas.save(out/'mask_top_mono4k_PREVIEW.png')
    metadata = dict(printer='Anycubic Photon Mono 4K', resolution=[width,height],
                    assumed_pixel_pitch_mm=pitch, nominal_board_size_mm=[board_w,board_h],
                    pixels_offset=[ox,oy], flip_x=flip_x, flip_y=flip_y,
                    minimum_image_edge_margin_mm=margin_mm,
                    uv_pad_clearance_mm=uv_pad_clearance_mm,
                    requested_exposure_seconds=exposure_s, requested_uv_power_percent=uv_power,
                    output_format='PNG only: NOT a printer-ready .pwma file',
                    warning='Exposure/time settings are not embedded in PNG; validate resin process and alignment on coupon')
    (out/'mask_settings.json').write_text(json.dumps(metadata,indent=2),encoding='utf-8')
    return metadata


def run(args):
    additional = getattr(args, 'additional_tool_dias', []) or []
    if additional:
        if len(additional) > 3:
            raise ValueError('At most five mills may be requested')
        raise ValueError('Three to five cutters are not supported: residual partition and prior-stage swept-stock verification are required')
    spindle_spinup_s = getattr(args, 'spindle_spinup_s', 0)
    insert_spindle_dwell([], spindle_spinup_s)
    progress = ProgressEmitter()
    plungeable = getattr(args, 'mill_plungeable', False) is True
    tolerance = getattr(args, 'tool_dia_tolerance_mm', 0)
    clearance = getattr(args, 'copper_clearance_mm', 0)
    tab_count = getattr(args, 'outline_tab_count', 0)
    tab_width = getattr(args, 'outline_tab_width_mm', 2.0)
    pass_depth = getattr(args, 'outline_pass_depth_mm', None)
    ramp_angle = getattr(args, 'ramp_angle_deg', 0)
    outline_feed = getattr(args, 'outline_feed', None)
    drill_feed = getattr(args, 'drill_feed', None)
    finish_feed = getattr(args, 'finish_feed', None)
    passes = getattr(args, 'isolation_passes_per_side', 1)
    radial_step = getattr(args, 'isolation_radial_step_mm', .15)
    finish_allowance = getattr(args, 'isolation_finish_allowance_mm', 0)
    finish_repeats = getattr(args, 'isolation_finish_repeats', 0)
    if not isinstance(passes, int) or not 1 <= passes <= 8 or not isinstance(finish_repeats, int) or not 0 <= finish_repeats <= 2 or any(not math.isfinite(v) for v in (radial_step, finish_allowance)) or not .01 <= radial_step <= 2 or not 0 <= finish_allowance <= .3:
        raise ValueError('Invalid isolation pass/step/finish controls')
    custom_isolation = passes != 1 or finish_allowance != 0 or finish_repeats != 0
    if custom_isolation and getattr(args, 'fine_tool_dia', None) is not None:
        raise ValueError('Custom isolation offsets require a single cutter; staged residual certification unavailable')
    if finish_feed is not None and (not math.isfinite(finish_feed) or not 1 <= finish_feed <= 750):
        raise ValueError('Fine-stage feed must be finite and between 1 and 750 mm/min')
    if finish_feed is not None and getattr(args, 'fine_tool_dia', None) is None:
        raise ValueError('Fine-stage feed requires an explicit fine cutter')
    peck_depth = getattr(args, 'drill_peck_depth_mm', 0)
    if not math.isfinite(peck_depth) or (peck_depth != 0 and not 0.001 <= peck_depth <= 2):
        raise ValueError('Drill peck depth must be 0 or 0.001–2 mm')
    retract_height = getattr(args, 'drill_retract_above_surface_mm', None)
    if retract_height is not None and (not math.isfinite(retract_height) or
            not 0.5 <= retract_height <= 10 or retract_height < args.safe_z or peck_depth == 0):
        raise ValueError('Drill retract requires peck and height 0.5–10 mm at or above safe Z')
    if outline_feed is not None and (not math.isfinite(outline_feed) or not 1 <= outline_feed <= 750):
        raise ValueError('Outline feed must be 1–750 mm/min')
    if drill_feed is not None and (not math.isfinite(drill_feed) or not 1 <= drill_feed <= 500):
        raise ValueError('Drill feed must be 1–500 mm/min')
    if not isinstance(tab_count, int) or not 0 <= tab_count <= 24 or not math.isfinite(tab_width) or not 0.1 <= tab_width <= 20:
        raise ValueError('Invalid outline tab count or width')
    if not (0 < args.tool_dia < 5 and 0 < args.safe_z < 30 and args.cut_z < 0 and
            args.drill_z < 0 and 0 < args.feed <= 750 and 0 < args.plunge <= 750 and
            550 <= args.rpm <= 12000 and 0 <= args.mask_margin <= 15 and
            math.isfinite(args.uv_pad_clearance_mm) and 0 <= args.uv_pad_clearance_mm <= 2):
        raise ValueError('Parameters out of conservative configured range')
    from pwma_export import resolve_uvtools_cmd, export_pwma
    preview_only = getattr(args, 'preview_only', False)
    converter = None if preview_only else resolve_uvtools_cmd(args.uvtools_cmd)
    src, out = Path(args.input), Path(args.output)
    out.mkdir(parents=True, exist_ok=True)
    files = source_files(src, out)
    progress.update('input_files', len(files), len(files))
    copper_file = select(files,'.gtl')
    bottom_file = select(files,'.gbl', required=False)
    outline_file = select(files,'.gko')
    mask_file = select(files,'.gts')
    drills = [f for f in files if f.suffix.lower() in ('.drl','.xln')]
    if not drills:
        raise ValueError('No Excellon drill files')
    copper = GerberFile.open(copper_file)
    outline = GerberFile.open(outline_file)
    mask = GerberFile.open(mask_file)
    progress.update('gerber_files', 3, 3)
    bb = outline.bounding_box()
    if not bb or any(not math.isfinite(v) for pair in bb for v in pair):
        raise ValueError('Invalid outline bounding box')
    origin = bb[0]
    board = Polygon(outline_contour(outline))
    if not board.is_valid or board.is_empty:
        raise ValueError('Invalid board outline for side-entry clearance')
    tab_intervals = write_outline_tabs(outline_contour(outline), out/'board_outline_REVIEW.nc',
                                       tab_count, tab_width, args.safe_z, args.drill_z,
                                       args.feed if outline_feed is None else outline_feed, args.plunge, args.rpm, origin,
                                       pass_depth, ramp_angle)
    copper_shape = copper_geometry(copper, progress)
    # Source artwork is reference geometry only. No candidate paths are exposed.
    from preview_export import export_preview
    snapshots = PreviewSnapshots(out)
    remove_partial_preview(out)
    source_preview_path = out / '.preview_source.json'
    try:
        source_preview = export_preview(out / 'input' if src.is_file() else src,
                                        source_preview_path)
        snapshots.publish(source_preview, 'copper')
    finally:
        source_preview_path.unlink(missing_ok=True)
    minimum_gap = minimum_island_gap(copper_shape)
    fine_dia = getattr(args, 'fine_tool_dia', None)
    staged = None
    if fine_dia is not None:
        progress.update('staged_geometry', 0, 2)
        staged_paths = staged_isolation_paths(copper_shape, args.tool_dia, fine_dia, tolerance, clearance)
        progress.update('staged_geometry', 0, 2)
        try:
            staged = write_staged_isolation(staged_paths, out, board, copper_shape, origin,
                                            args.safe_z, args.cut_z, args.feed, args.plunge, args.rpm,
                                            rough_plungeable=plungeable,
                                            fine_plungeable=getattr(args, 'fine_mill_plungeable', False), tolerance=tolerance,
                                            finish_feed=finish_feed,
                                            fine_optimizer_max_contour_points=getattr(args, 'fine_optimizer_max_contour_points', None),
                                            progress=progress,
                                            draft_callback=lambda stage, paths: snapshots.publish(source_preview, stage, paths),
                                            candidate_callback=lambda candidate: snapshots.publish(source_preview, 'fine', candidate=candidate))
        except Exception:
            remove_partial_preview(out)
            raise
        progress.update('staged_geometry', 2, 2)
    expanded, blocked_gaps = isolation_geometry(copper_shape, args.tool_dia, tolerance, clearance)
    paths = list(boundary_lines(expanded))
    progress.update('top_paths', len(paths), len(paths))
    if not paths:
        raise ValueError('Empty isolation paths')
    isolation_audit = {}
    if fine_dia is None:
        if custom_isolation:
            paths, isolation_audit['top'] = planned_isolation_paths(copper_shape, board, args.tool_dia, tolerance, clearance, passes, radial_step, finish_allowance, finish_repeats, origin)
        count = gcode_paths(paths, out/'top_isolation_REVIEW.nc', 'TOP ISOLATION',
                            args.safe_z,args.cut_z,args.feed,args.plunge,args.rpm,origin, plungeable=plungeable,
                            board=board, copper=copper_shape, cutter_radius=(args.tool_dia+tolerance)/2)
    else:
        count = staged['stages'][0]['path_count'] + staged['stages'][1]['path_count']
    bottom_count = 0
    bottom_staged = None
    if bottom_file:
        bottom = GerberFile.open(bottom_file)
        bottom_copper = copper_geometry(bottom, progress, 'copper_bottom')
        bottom_expanded, _ = isolation_geometry(bottom_copper, args.tool_dia, tolerance, clearance)
        bottom_paths = flip_bottom_paths(list(boundary_lines(bottom_expanded)), bb)
        bottom_copper = affine_transform(bottom_copper, [-1, 0, 0, 1, bb[0][0] + bb[1][0], 0])
        if not bottom_paths:
            raise ValueError('Empty bottom isolation paths')
        if fine_dia is None:
            if custom_isolation:
                bottom_paths, isolation_audit['bottom'] = planned_isolation_paths(bottom_copper, board, args.tool_dia, tolerance, clearance, passes, radial_step, finish_allowance, finish_repeats, origin)
            bottom_count = gcode_paths(bottom_paths, out/'bottom_isolation_REVIEW.nc', 'BOTTOM ISOLATION AFTER MANUAL FLIP',
                                       args.safe_z,args.cut_z,args.feed,args.plunge,args.rpm,origin, plungeable=plungeable,
                                       board=board, copper=bottom_copper, cutter_radius=(args.tool_dia+tolerance)/2)
        else:
            import tempfile
            with tempfile.TemporaryDirectory() as stage_dir:
                stage_dir = Path(stage_dir)
                bottom_staged = write_staged_isolation(
                    staged_isolation_paths(bottom_copper, args.tool_dia, fine_dia, tolerance, clearance),
                    stage_dir, board, bottom_copper, origin, args.safe_z, args.cut_z, args.feed,
                    args.plunge, args.rpm, rough_plungeable=plungeable,
                    fine_plungeable=getattr(args, 'fine_mill_plungeable', False), tolerance=tolerance,
                    finish_feed=finish_feed,
                    fine_optimizer_max_contour_points=getattr(args, 'fine_optimizer_max_contour_points', None))
                for stage in bottom_staged['stages']:
                    old = stage['nc_file']
                    stage['nc_file'] = old.replace('top_', 'bottom_', 1)
                    (out / stage['nc_file']).write_bytes((stage_dir / old).read_bytes())
                    bottom_count += stage['path_count']
                checkpoint = 'manual_bottom_toolchange_checkpoint_REVIEW.nc'
                (out / checkpoint).write_bytes((stage_dir / bottom_staged['checkpoint']).read_bytes())
                bottom_staged['checkpoint'] = checkpoint
                bottom_staged['staged_order'] = [bottom_staged['stages'][0]['nc_file'], checkpoint,
                    'MANUAL TOOL CHANGE AND Z ZERO VERIFICATION', bottom_staged['stages'][1]['nc_file']]
    if bottom_file:
        # Review-only checkpoint: never append backside motion after M0/M2.
        # The actual GRBL firmware and sender's M0 behavior remain unverified.
        (out/'manual_flip_checkpoint_REVIEW.nc').write_text(
            '\n'.join(['(REVIEW ONLY - NOT A COMBINED JOB)',
                       '(RUN ONLY AFTER TOP JOB HAS FINISHED; VERIFY Z CLEARANCE)',
                       'G21 G90 G94', f'G0 Z{args.safe_z:.3f}', 'M5', 'M0', 'M2']) + '\n',
            encoding='utf-8')
    jobs = drill_jobs(drills,out,origin,args.safe_z,args.drill_z,
                      args.plunge if drill_feed is None else drill_feed,args.rpm,peck_depth,retract_height)
    progress.update('drill_files', len(drills), len(drills))
    meta = mask_image(mask,bb,out,args.mask_margin,args.flip_x,args.flip_y,args.exposure_s,args.uv_power,
                      args.uv_pad_clearance_mm)
    progress.update('mask', 1, 1)
    if converter:
        result = export_pwma(out/'mask_top_mono4k_PREVIEW.png', out/'mask_top_mono4k.pwma',
                             converter, args.exposure_s)
        progress.update('pwma', 1, 1)
        meta['pwma'] = result
        meta['output_format'] = 'PWMA (UVtools reopened; printer acceptance untested)'
        meta['warning'] = ('UVtools verified one decoded layer; requested UV power is not embedded. '
                           'Validate printer acceptance, orientation, exposure and alignment on coupon.')
        (out/'mask_settings.json').write_text(json.dumps(meta, indent=2), encoding='utf-8')
    # Explicit fixture geometry is required; absent data leaves NC untouched.
    from jog_order import optimize_output
    radii = {}
    if fine_dia is None:
        radii['top_isolation_REVIEW.nc'] = (args.tool_dia + tolerance) / 2
    else:
        for stage in staged['stages']:
            radii[stage['nc_file']] = (stage['tool_diameter_mm'] + tolerance) / 2
    if bottom_file:
        if fine_dia is None:
            radii['bottom_isolation_REVIEW.nc'] = (args.tool_dia + tolerance) / 2
        else:
            for stage in bottom_staged['stages']:
                radii[stage['nc_file']] = (stage['tool_diameter_mm'] + tolerance) / 2
    fixture_allowance = getattr(args, 'fixture_obstacle_allowance_xy_mm', 0)
    jog_order = optimize_output(out, getattr(args, 'jog_fixture', None), args.safe_z, radii, fixture_allowance)
    if spindle_spinup_s:
        # Rewrite only generated operation jobs; never touch manual checkpoints.
        nc_jobs = ['board_outline_REVIEW.nc']
        nc_jobs += ([stage['nc_file'] for stage in staged['stages']] if staged else ['top_isolation_REVIEW.nc'])
        if bottom_file:
            nc_jobs += ([stage['nc_file'] for stage in bottom_staged['stages']] if bottom_staged else ['bottom_isolation_REVIEW.nc'])
        nc_jobs += list(jobs)
        for name in nc_jobs:
            target = out / name
            if target.exists():
                original = target.read_text(encoding='ascii')
                target.write_text('\n'.join(insert_spindle_dwell(original.splitlines(), spindle_spinup_s)) + '\n', encoding='ascii')
    manifest = dict(input=str(src), outline_bbox_mm=bb, cnc_origin_mm=origin,
                     spindle_spinup_s=spindle_spinup_s,
                     spindle_dwell_notice='Timed GRBL G4 P seconds after each M3; no spindle-ready feedback or machine qualification.',
                    drill_peck_depth_mm=peck_depth,
                    drill_retract_above_surface_mm=retract_height,
                    jog_order=jog_order,
                    fixture_obstacle_allowance_xy_mm=fixture_allowance,
                     outline_tab_count=tab_count, outline_tab_width_mm=tab_width,
                     outline_pass_depth_mm=pass_depth, ramp_angle_deg=ramp_angle,
                     outline_uncut_intervals_mm=tab_intervals,
                     outline_tab_notice='Uncut full-depth contour bridges only; no Z ramps or inferred fixture strength.',
                    isolation_tool_dia_mm=args.tool_dia,
                    memory_limit_bytes=args.memory_limit_bytes,
                    planner_memory_budget_bytes=args.memory_limit_bytes // 2,
                    isolation_tool_dia_tolerance_mm=tolerance,
                    isolation_copper_clearance_mm=clearance,
                    finish_feed_xy_mm_min=finish_feed,
                    isolation_passes_per_side=passes, isolation_radial_step_mm=radial_step,
                    isolation_finish_allowance_mm=finish_allowance, isolation_finish_repeats=finish_repeats,
                    isolation_coverage_audit=isolation_audit,
                    isolation_effective_dia_mm=args.tool_dia+tolerance+2*clearance,
                    minimum_copper_island_gap_mm=minimum_gap,
                    blocked_copper_gap_count=len(blocked_gaps), blocked_copper_gaps=blocked_gaps,
                    isolation_warning=('Blocked gaps between disconnected copper islands; no tool-centre contour fits. '
                                       'Other PCB gaps and access routes are not certified.' if blocked_gaps else
                                       'No blocked gaps between disconnected copper islands detected; other access routes are not certified.'),
                    multi_tool=staged,
                    omission_count=len(staged['omitted_residuals']) if staged else 0,
                    omission_area_mm2=sum(region['area_mm2'] for region in staged['omitted_residuals']) if staged else 0,
                    isolation_contours=count,
                    two_sided=dict(flip_axis='X', automatic_resume=False, bottom_isolation_contours=bottom_count,
                        bottom_multi_tool=bottom_staged,
                        pause_checkpoint='manual_flip_checkpoint_REVIEW.nc' if bottom_file else None,
                        operator_confirmation_required=True, checkpoint_firmware_verified=False,
                        staged_order=((staged['staged_order'] if staged else ['top_isolation_REVIEW.nc']) +
                            ['manual_flip_checkpoint_REVIEW.nc', 'MANUAL FLIP AND REGISTRATION VERIFICATION',
                             'RESET TO FIRST MILL AND VERIFY Z ZERO'] +
                            (bottom_staged['staged_order'] if bottom_staged else ['bottom_isolation_REVIEW.nc'])) if bottom_file else [],
                        registration=('Use two non-collinear tooling pins in a rigid fixture, located and verified from '
                                      'the same outline datum. Flip the board physically about its Y axis (mirror X); '
                                      'verify pin fit, bottom-up orientation, X/Y work zero, stock height and Z zero '
                                      'before loading bottom_isolation_REVIEW.nc. Stop the first job, confirm spindle '
                                      'fully stopped and tool clear, then flip manually. Never concatenate or auto-resume. '
                                      'Gerber drill holes are not automatically validated as tooling pins.')),
                    drill_counts=jobs, mask=meta, files=dict(copper=copper_file.name,
                    bottom_copper=bottom_file.name if bottom_file else None,
                    outline=outline_file.name,mask=mask_file.name,drills=[f.name for f in drills]),
                    status=('CANDIDATE; native PWMA reopened by UVtools; not printer-verified'
                            if converter else
                            'PREVIEW ONLY; not machine-verified; not native printer format'))
    if getattr(args, 'large_area_targets', None):
        from large_area_targets import attach_job_review
        attach_job_review(args.large_area_targets, out / 'input' if src.is_file() else src,
                          manifest, source_preview)
    if getattr(args, 'pocket_clear', False):
        from pocket_clearing import generate
        from large_area_targets import validate_pocket_settings
        validate_pocket_settings(True, args.large_area_targets, args.pocket_overlap_percent,
                                 args.pocket_max_depth_mm)
        targets = json.loads(Path(args.large_area_targets).read_text(encoding='utf-8'))
        if set(targets) != {'targets'} or not isinstance(targets['targets'], list):
            raise ValueError('Pocket requires explicit targets array')
        if not getattr(args, 'pocket_fixture', None):
            raise ValueError('Pocket requires explicit fixture inventory')
        fixture_data = json.loads(Path(args.pocket_fixture).read_text(encoding='utf-8'))
        if set(fixture_data) != {'polygons_mm'} or not isinstance(fixture_data['polygons_mm'], list):
            raise ValueError('Invalid pocket fixture geometry')
        fixture_polygons = [Polygon(p) for p in fixture_data['polygons_mm']]
        if any(not polygon.is_valid or polygon.is_empty for polygon in fixture_polygons):
            raise ValueError('Invalid pocket fixture polygons')
        fixture = unary_union(fixture_polygons)
        bottom_geometry = copper_geometry(GerberFile.open(bottom_file)) if bottom_file else None
        manifest['explicit_pocket'] = generate(targets['targets'], board, copper_shape, bottom_geometry,
            fixture, args.tool_dia, args.pocket_overlap_percent, args.pocket_max_depth_mm,
            args.cut_z, args.safe_z, args.feed, args.plunge, args.rpm, origin, out,
            plungeable=plungeable, clearance_mm=clearance, strategy=args.pocket_strategy)
        manifest['pocket_strategy'] = args.pocket_strategy
        manifest['pocket_candidate_count'] = len(targets['targets'])
    (out/'manifest.json').write_text(json.dumps(manifest,indent=2),encoding='utf-8')
    expected = ['manifest.json', 'mask_settings.json', 'mask_top_mono4k_PREVIEW.png',
                'board_outline_REVIEW.nc']
    expected.append('mask_top_mono4k.pwma' if converter else 'top_isolation_REVIEW.nc' if fine_dia is None else 'top_isolation_rough_REVIEW.nc')
    if not all((out / name).is_file() and (out / name).stat().st_size for name in expected):
        raise ValueError('Missing or empty CAM artifact')
    final_preview_path = out / 'preview.json'
    final_preview = export_preview(out, final_preview_path)
    snapshots.publish(final_preview, 'final')
    progress.verified()
    print(json.dumps({k:manifest[k] for k in ('isolation_contours','drill_counts','status')},indent=2))


def run_atomic(args):
    """Publish a CLI job only after every artifact and preview succeeds."""
    import tempfile
    target = Path(args.output)
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='.cam-pending-', dir=target.parent) as temporary:
        pending = Path(temporary) / 'job'
        pending.mkdir()
        original = args.output
        try:
            args.output = str(pending)
            run(args)
            # The native file was reopened in staging; publish its final location.
            manifest_path = pending / 'manifest.json'
            manifest = json.loads(manifest_path.read_text(encoding='utf-8'))
            pwma = manifest['mask'].get('pwma')
            if pwma is not None:
                staged_pwma = pending / 'mask_top_mono4k.pwma'
                if Path(pwma['path']).resolve() != staged_pwma.resolve() or not staged_pwma.is_file():
                    raise ValueError('Reopened PWMA metadata does not match staged artifact')
                pwma['path'] = str((target / staged_pwma.name).resolve())
                manifest_path.write_text(json.dumps(manifest, indent=2), encoding='utf-8')
            # The manifest's input is the actual source; no staging path is persisted.
            if target.exists():
                backup = Path(temporary) / 'previous'
                target.rename(backup)
                try:
                    pending.rename(target)
                except BaseException:
                    backup.rename(target)
                    raise
            else:
                pending.rename(target)
        finally:
            args.output = original


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('input'); parser.add_argument('output')
    parser.add_argument('--memory-limit-bytes', type=int, default=8 * 1024**3,
                        help='Host Job Object aggregate cap; secondary process diagnostic only')
    parser.add_argument('--tool-dia',type=float,default=.2)
    parser.add_argument('--isolation-passes-per-side', type=int, default=1)
    parser.add_argument('--isolation-radial-step-mm', type=float, default=.15)
    parser.add_argument('--isolation-finish-allowance-mm', type=float, default=0)
    parser.add_argument('--isolation-finish-repeats', type=int, default=0)
    parser.add_argument('--fine-tool-dia', type=float, help='Explicit second isolation cutter diameter (mm)')
    parser.add_argument('--fine-optimizer-max-contour-points', type=int, default=None,
                        help='Review-only fine contour shortening eligibility (3–1024 vertices; absent retains 512)')
    parser.add_argument('--additional-tool-dia', type=float, action='append', dest='additional_tool_dias',
                        help='Reserved third through fifth mill; rejected until swept residual verification exists')
    parser.add_argument('--fine-mill-plungeable', action='store_true', help='Explicitly certify fine cutter vertical entry')
    parser.add_argument('--tool-dia-tolerance-mm',type=float,default=0,
                        help='Maximum positive cutter diameter oversize in mm (0–0.5)')
    parser.add_argument('--copper-clearance-mm',type=float,default=0,
                        help='Additional radial clearance beyond maximum cutter edge in mm (0–0.5)')
    parser.add_argument('--safe-z',type=float,default=2)
    parser.add_argument('--jog-fixture', help='JSON measured fixture polygons and stock height in work coordinates; absent disables ordering')
    parser.add_argument('--fixture-obstacle-allowance-xy-mm', type=float, default=0,
                        help='Additional radial XY fixture obstacle margin (0–5 mm); requires --jog-fixture')
    parser.add_argument('--cut-z',type=float,default=-.05)
    parser.add_argument('--drill-z',type=float,default=-1.8)
    parser.add_argument('--outline-tab-count',type=int,default=0)
    parser.add_argument('--outline-tab-width-mm',type=float,default=2.0)
    parser.add_argument('--outline-pass-depth-mm',type=float,default=None,
                        help='Explicit contour pass depth 0.02–1 mm; absent retains legacy single-pass NC')
    parser.add_argument('--ramp-angle-deg',type=float,default=0,
                        help='Reserved 0–5 degrees; nonzero fails closed until swept entry is certified')
    parser.add_argument('--feed',type=float,default=100)
    parser.add_argument('--spindle-spinup-s', type=float, default=0,
                        help='Review-only bounded GRBL G4 P dwell after M3 (0–15 s); no spindle-ready feedback')
    parser.add_argument('--outline-feed',type=float,help='Outline XY feed only (1–750 mm/min); absent uses --feed')
    parser.add_argument('--drill-feed',type=float,help='Drilling Z feed only (1–500 mm/min); absent uses --plunge')
    parser.add_argument('--finish-feed',type=float,help='Fine cutter XY feed only (1–750 mm/min); requires --fine-tool-dia')
    parser.add_argument('--drill-peck-depth-mm',type=float,default=0,
                        help='Maximum depth increment per drill peck (0 disables; 0.001–2 mm); full safe-Z retract between pecks')
    parser.add_argument('--drill-retract-above-surface-mm',type=float,
                        help='Optional peck-only intermediate retract Z (0.5–10 mm; must be >= safe Z; board top Z=0)')
    parser.add_argument('--plunge',type=float,default=40)
    parser.add_argument('--mill-plungeable', action='store_true', help='Explicitly verified mill can enter stock vertically; absent means reject isolation NC')
    parser.add_argument('--rpm',type=int,default=10000)
    parser.add_argument('--mask-margin',type=float,default=2)
    parser.add_argument('--uv-pad-clearance-mm',type=float,default=0,
                        help='Extra radial clearance around UV pad openings in mm (0–2)')
    parser.add_argument('--flip-x',action='store_true')
    parser.add_argument('--flip-y',action='store_true')
    parser.add_argument('--exposure-s',type=float,default=15)
    parser.add_argument('--uv-power',type=int,default=50)
    parser.add_argument('--uvtools-cmd', help='Path to UVtoolsCmd.exe (auto-discovered if omitted); required for native PWMA')
    parser.add_argument('--preview-only', action='store_true', help='Explicitly skip native PWMA export; PNG is NOT printer-ready')
    parser.add_argument('--large-area-targets', help='Explicit JSON polygons for diagnostic review only; never generates clearing NC')
    parser.add_argument('--pocket-clear', action='store_true', help='Opt-in explicit review-only pocket NC; never infer a target')
    parser.add_argument('--pocket-strategy', choices=('straight', 'concentric'), default='straight')
    parser.add_argument('--pocket-overlap-percent', type=float, default=40)
    parser.add_argument('--pocket-max-depth-mm', type=float, default=0.1)
    parser.add_argument('--pocket-fixture', help='Physical XY fixture keepout JSON; absent fixture remains unverified')
    args=parser.parse_args()
    from memory_guard import start_rss_guard
    start_rss_guard(args.memory_limit_bytes)
    with warnings.catch_warnings(record=True) as captured:
        warnings.simplefilter('always')
        run_atomic(args)
        for w in captured:
            print('PARSER WARNING:',str(w.message), file=sys.stderr)
