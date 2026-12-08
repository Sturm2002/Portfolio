"""Occupancy-grid/distance-field coverage walks in exact cutter-fit space."""
from __future__ import annotations

import math
import re
from dataclasses import dataclass
from pathlib import Path

from shapely import wkb
from shapely.geometry import GeometryCollection, LineString, Polygon
from shapely.ops import unary_union


NC_GUARD_MM = 0.00008


@dataclass(frozen=True)
class GridCoverage:
    paths: tuple
    path_kinds: tuple
    fit: object
    pitch_mm: float
    covered_area_mm2: float
    omitted_area_mm2: float
    component_count: int


def _polygons(geometry):
    if geometry.is_empty:
        return []
    if geometry.geom_type == "Polygon":
        return [geometry]
    return [polygon for part in getattr(geometry, "geoms", ()) for polygon in _polygons(part)]


def _lines(geometry):
    if geometry.is_empty:
        return []
    if geometry.geom_type in ("LineString", "LinearRing"):
        line = LineString(geometry.coords)
        return [line] if line.length > 1e-10 else []
    return [line for part in getattr(geometry, "geoms", ()) for line in _lines(part)]


def _rounded_segment(a, b):
    return LineString([(round(a[0], 4), round(a[1], 4)),
                       (round(b[0], 4), round(b[1], 4))])


def _safe(fit, a, b):
    if math.dist(a, b) < 1e-10:
        return True
    return (fit.covers(LineString([a, b])) and
            fit.buffer(NC_GUARD_MM).covers(_rounded_segment(a, b)))


def _scan_network(component, pitch, horizontal):
    minx, miny, maxx, maxy = component.bounds
    low, high = (miny, maxy) if horizontal else (minx, maxx)
    intervals = max(1, math.ceil((high - low) / pitch))
    # Half-cell rows avoid fragile boundary tangencies while keeping pitch bounded.
    levels = [low + (index + .5) * (high - low) / intervals for index in range(intervals)]
    rows = []
    network = []
    for level in levels:
        probe = (LineString([(minx - 1, level), (maxx + 1, level)]) if horizontal else
                 LineString([(level, miny - 1), (level, maxy + 1)]))
        runs = _lines(component.intersection(probe))
        runs.sort(key=lambda line: (line.bounds[0], line.bounds[1]))
        rows.append(runs)
        network.extend(runs)
    # Join adjacent lanes only through their common interior interval. This is a
    # certified pitch-sized stepover, not a second dense lattice of cutter paths.
    for row_index, (row_a, row_b) in enumerate(zip(rows, rows[1:])):
        first_index = second_index = 0
        while first_index < len(row_a) and second_index < len(row_b):
            first, second = row_a[first_index], row_b[second_index]
            fa, fb = (first.bounds[0], first.bounds[2]) if horizontal else (first.bounds[1], first.bounds[3])
            sa, sb = (second.bounds[0], second.bounds[2]) if horizontal else (second.bounds[1], second.bounds[3])
            lo, hi = max(fa, sa), min(fb, sb)
            if hi - lo > 1e-9:
                # Alternate overlap endpoints to form true serpentine lanes. A
                # midpoint connector creates a degree-four T at every row and
                # forces either DFS recutting or thousands of separate trails.
                along = hi if row_index % 2 == 0 else lo
                a = (along, first.coords[0][1]) if horizontal else (first.coords[0][0], along)
                b = (along, second.coords[0][1]) if horizontal else (second.coords[0][0], along)
                if _safe(component, a, b):
                    network.append(LineString([a, b]))
            if fb <= sb:
                first_index += 1
            if sb <= fb:
                second_index += 1
    return network


def _continuous_network_walks(lines):
    """Deterministic minimum edge-disjoint trails via virtual super-nodes."""
    def key(point):
        return round(point[0], 10), round(point[1], 10)

    # Node the network, retaining exact duplicate input edges as multiedges.
    counts = {}
    for line in lines:
        coords = [key(p) for p in line.coords]
        for a, b in zip(coords, coords[1:]):
            if a != b:
                edge = tuple(sorted((a, b)))
                counts[edge] = counts.get(edge, 0) + 1
    pairs = []
    for line in _lines(unary_union(lines)):
        coords = [key(p) for p in line.coords]
        for a, b in zip(coords, coords[1:]):
            if a != b:
                edge = tuple(sorted((a, b)))
                pairs.extend([edge] * counts.get(edge, 1))
    pairs.sort()
    adjacency = {}
    for edge_id, (a, b) in enumerate(pairs):
        adjacency.setdefault(a, []).append((edge_id, b))
        adjacency.setdefault(b, []).append((edge_id, a))

    walks, remaining = [], set(adjacency)
    while remaining:
        seed = min(remaining)
        component, pending = set(), [seed]
        while pending:
            node = pending.pop()
            if node in component:
                continue
            component.add(node)
            pending.extend(neighbor for _, neighbor in adjacency[node])
        remaining -= component
        odd = sorted(node for node in component if len(adjacency[node]) % 2)
        local = {node: list(adjacency[node]) for node in component}
        virtual, super_node = set(), ('virtual', seed)
        next_id = len(pairs)
        for node in odd:
            virtual.add(next_id)
            local[node].append((next_id, super_node))
            local.setdefault(super_node, []).append((next_id, node))
            next_id += 1
        for links in local.values():
            links.sort(key=lambda item: (str(item[1]), item[0]), reverse=True)
        used, node_stack, edge_stack, circuit_nodes, circuit_edges = set(), [super_node if odd else seed], [], [], []
        while node_stack:
            node = node_stack[-1]
            while local[node] and local[node][-1][0] in used:
                local[node].pop()
            if local[node]:
                edge_id, neighbor = local[node].pop()
                used.add(edge_id); node_stack.append(neighbor); edge_stack.append(edge_id)
            else:
                circuit_nodes.append(node_stack.pop())
                if edge_stack:
                    circuit_edges.append(edge_stack.pop())
        circuit_nodes.reverse(); circuit_edges.reverse()
        if not odd:
            walks.append(LineString(circuit_nodes)); continue
        trail = []
        for index, edge_id in enumerate(circuit_edges):
            if edge_id in virtual:
                if len(trail) > 1:
                    walks.append(LineString(trail))
                trail = []
            else:
                if not trail:
                    trail = [circuit_nodes[index]]
                trail.append(circuit_nodes[index + 1])
        if len(trail) > 1:
            walks.append(LineString(trail))
    return walks


def _join_boundaries(component, paths):
    """Preserve walls without quadratic endpoint-to-vertex searching.

    A boundary is one additional certified chain. The serializer may safely join
    it later, but planning runtime is bounded independently of artwork vertices.
    """
    return [*paths, LineString(component.exterior.coords),
            *(LineString(ring.coords) for ring in component.interiors)]


def _grid_walks(component, pitch):
    """Boustrophedon lanes at the requested physical stepover.

    Evaluate both principal orientations and retain the one with fewer certified
    chains, then shorter cutting length.  Unlike the former DFS grid traversal,
    this does not visit every cell edge and therefore cannot silently turn a
    1 mm lane spacing into a dense square lattice.
    """
    candidates = []
    for horizontal in (True, False):
        lanes = _continuous_network_walks(_scan_network(component, pitch, horizontal))
        # Certified chain count dominates. For equal counts, prefer less cutting
        # (including deterministic DFS backtracking), then fewer retained vertices.
        score = (len(lanes), sum(line.length for line in lanes),
                 sum(len(line.coords) for line in lanes), not horizontal)
        candidates.append((score, lanes))
    lanes = min(candidates, key=lambda item: item[0])[1]
    paths = _join_boundaries(component, lanes)
    return paths, len(lanes)


def plan_grid_coverage(fit, tool_diameter_mm, pitch_mm, *, lane_kind='infill'):
    if (fit.is_empty or not fit.is_valid or tool_diameter_mm <= 0 or pitch_mm <= 0 or
            not all(math.isfinite(value) for value in (tool_diameter_mm, pitch_mm))):
        raise ValueError("Invalid occupancy-grid coverage input")
    radius = tool_diameter_mm / 2
    paths = []
    path_kinds = []
    components = _polygons(fit)
    for component in sorted(components, key=lambda polygon: polygon.bounds):
        component_paths, lane_count = _grid_walks(component, pitch_mm)
        paths.extend(component_paths)
        path_kinds.extend([lane_kind] * lane_count)
        path_kinds.extend(['wall'] * (len(component_paths) - lane_count))
    if any(not fit.buffer(NC_GUARD_MM).covers(path) for path in paths):
        raise ValueError("Grid walk escaped exact cutter-fit space")
    sweep = (unary_union([path.buffer(radius, quad_segs=16) for path in paths])
             if paths else GeometryCollection())
    target = fit.buffer(radius).buffer(-radius)
    covered = target.intersection(sweep).area
    omitted = target.difference(sweep).area
    return GridCoverage(tuple(paths), tuple(path_kinds), fit, pitch_mm, covered, omitted, len(components))


def _medial_corridor_lanes(component, pitch_mm):
    """Return certified centerlines for sub-stepover necks in a concentric fit.

    Eroding the fit by half a stepover identifies broad regions where two distinct
    contour sides can exist.  Components that disappear are narrow necks/branches;
    sample their single cross-section midpoint and emit one longitudinal lane.
    """
    core = component.buffer(-pitch_mm / 2, join_style=2)
    narrow = component.difference(core.buffer(pitch_mm / 2, join_style=2))
    candidates = []
    minx, miny, maxx, maxy = component.bounds
    for region in sorted(_polygons(narrow), key=lambda polygon: polygon.bounds):
        left, bottom, right, top = region.bounds
        horizontal = right - left >= top - bottom
        low, high = (left, right) if horizontal else (bottom, top)
        if high - low <= pitch_mm:
            continue
        stations = [low + (index + .5) * (high - low) / 96 for index in range(96)]
        points = []
        for station in stations:
            probe = (LineString([(station, miny - 1, ), (station, maxy + 1)]) if horizontal else
                     LineString([(minx - 1, station), (maxx + 1, station)]))
            runs = [run for run in _lines(component.intersection(probe))
                    if run.distance(region) <= pitch_mm / 2 + 1e-9]
            if len(runs) != 1 or runs[0].length >= pitch_mm - 1e-9:
                continue
            a, b = runs[0].coords[0], runs[0].coords[-1]
            points.append(((a[0] + b[0]) / 2, (a[1] + b[1]) / 2))
        if len(points) < 2:
            continue
        lane = LineString(points)
        rounded = LineString([(round(x, 4), round(y, 4)) for x, y in lane.coords])
        if component.buffer(NC_GUARD_MM).covers(rounded):
            candidates.append(lane)
    return candidates


def plan_concentric_coverage(fit, tool_diameter_mm, pitch_mm, *, lane_kind='infill'):
    """Cover exact cutter-fit components with deterministic nested offsets.

    The component boundary is the certified wall sweep.  Every subsequent level
    is a distinct inward offset at the physical stepover.  Polygon buffering
    preserves holes and splits narrow necks instead of manufacturing chords.
    """
    if (fit.is_empty or not fit.is_valid or tool_diameter_mm <= 0 or pitch_mm <= 0 or
            not all(math.isfinite(value) for value in (tool_diameter_mm, pitch_mm))):
        raise ValueError("Invalid concentric coverage input")
    radius = tool_diameter_mm / 2
    paths = []
    path_kinds = []
    components = _polygons(fit)
    for component in sorted(components, key=lambda polygon: polygon.bounds):
        medial_lanes = _medial_corridor_lanes(component, pitch_mm)
        medial_sweep = (unary_union([lane.buffer(pitch_mm / 2, cap_style=2)
                                     for lane in medial_lanes])
                        if medial_lanes else GeometryCollection())
        level = 0
        while True:
            inset = component if level == 0 else component.buffer(-level * pitch_mm, join_style=2)
            polygons = sorted(_polygons(inset), key=lambda polygon: polygon.bounds)
            if not polygons:
                break
            level_paths = []
            for polygon in polygons:
                rings = [LineString(polygon.exterior.coords),
                         *(LineString(ring.coords) for ring in polygon.interiors)]
                for ring in rings:
                    if medial_lanes and not ring.intersection(medial_sweep).is_empty:
                        pieces = _lines(ring.difference(medial_sweep))
                        level_paths.extend(pieces)
                    else:
                        level_paths.append(ring)
            level_paths = [path for path in level_paths
                           if path.length > 1e-10 and component.buffer(NC_GUARD_MM).covers(path)]
            if not level_paths:
                break
            paths.extend(level_paths)
            path_kinds.extend(['wall' if level == 0 else lane_kind] * len(level_paths))
            next_inset = component.buffer(-(level + 1) * pitch_mm, join_style=2)
            if next_inset.is_empty:
                # Offset polygons disappear at their medial limit. Finish the
                # remaining core with one last closed contour rather than leave
                # a sub-stepover island silently uncut.
                for polygon in polygons:
                    terminal = polygon.representative_point().buffer(
                        min(pitch_mm / 2, radius / 2), quad_segs=16).boundary
                    for ring in _lines(terminal):
                        if component.buffer(NC_GUARD_MM).covers(ring):
                            paths.append(ring)
                            path_kinds.append(lane_kind)
                break
            level += 1
        paths.extend(medial_lanes)
        path_kinds.extend(['isolation'] * len(medial_lanes))
    if any(not fit.buffer(NC_GUARD_MM).covers(path) for path in paths):
        raise ValueError("Concentric contour escaped exact cutter-fit space")
    sweep = (unary_union([path.buffer(radius, quad_segs=16) for path in paths])
             if paths else GeometryCollection())
    target = fit.buffer(radius).buffer(-radius)
    covered = target.intersection(sweep).area
    omitted = target.difference(sweep).area
    return GridCoverage(tuple(paths), tuple(path_kinds), fit, pitch_mm, covered, omitted, len(components))


def _cut_segments(text):
    x = y = None
    z = 0.0
    motion = None
    for raw in text.splitlines():
        words = dict(re.findall(r"([GXYZ])(-?\d+(?:\.\d+)?)", raw))
        if "G" in words:
            motion = int(float(words["G"]))
        nx = float(words.get("X", x)) if words.get("X", x) is not None else None
        ny = float(words.get("Y", y)) if words.get("Y", y) is not None else None
        nz = float(words.get("Z", z))
        if motion == 1 and z < 0 and nz < 0 and x is not None and y is not None and (nx, ny) != (x, y):
            yield LineString([(x, y), (nx, ny)])
        x, y, z = nx, ny, nz


def audit_grid_result(result, manifest):
    report = {}
    for side, nc_file in manifest["nc_files"].items():
        fits = [wkb.loads(bytes.fromhex(stage["tool_fit_wkb_hex"]))
                for stage in result["sides"][side]["passes"] if stage["paths_wkb_hex"]]
        segments = list(_cut_segments(Path(nc_file).read_text(encoding="ascii")))
        unsafe = [segment for segment in segments
                  if not any(fit.buffer(NC_GUARD_MM).covers(segment) for fit in fits)]
        report[side] = {"cut_segment_count": len(segments),
                        "unsafe_cut_segments": len(unsafe),
                        "rounded_cut_covered": not unsafe}
    return report



