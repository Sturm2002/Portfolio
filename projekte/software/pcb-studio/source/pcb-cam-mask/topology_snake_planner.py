"""Direct topology-aware boustrophedon coverage chains.

The planner materializes serial chains while scan lanes are generated.  It does
not build, node, or Euler-walk a lane graph: interval continuity between two
adjacent scan levels is the cell topology.
"""
from __future__ import annotations

from dataclasses import dataclass
from collections import defaultdict
import heapq
import math

from shapely.geometry import LineString, Point, box
from shapely.prepared import prep
from shapely.ops import triangulate, unary_union

NC_GUARD_MM = 0.00008
DEFAULT_MEMORY_BUDGET_BYTES = 4 * 1024 * 1024 * 1024
ESTIMATED_BYTES_PER_LANE = 192


class PlannerBudgetExceeded(ValueError):
    pass


@dataclass(frozen=True)
class BoustrophedonPlan:
    chains: tuple
    component_count: int
    lane_count: int
    connector_count: int
    orientation: str
    component_orientations: tuple
    split_merge_events: int
    failed_rounded_connectors: int
    cell_count: int = 0
    portal_count: int = 0
    portal_connector_count: int = 0


@dataclass(frozen=True)
class MonotoneDecomposition:
    cells: tuple
    portals: tuple
    portal_cells: tuple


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
        return [LineString(geometry.coords)] if geometry.length > 1e-10 else []
    return [line for part in getattr(geometry, "geoms", ()) for line in _lines(part)]


def _rounded_segment(a, b):
    return LineString([(round(a[0], 4), round(a[1], 4)),
                       (round(b[0], 4), round(b[1], 4))])


def _is_axis_rectangle(component):
    return not component.interiors and len(component.exterior.coords) == 5 and component.equals(box(*component.bounds))


def decompose_monotone_cells(component, horizontal):
    """Return true polygon cells and their positive-length shared portals.

    Atomic slabs are joined only across a one-to-one adjacency.  At a split or
    merge each incident slab remains a distinct cell and the shared boundary is
    retained as an explicit portal.  This is the Reeb graph of the polygon for
    the selected sweep axis, rather than a graph of sampled scan fragments.
    """
    rings = [component.exterior, *component.interiors]
    axis = 1 if horizontal else 0
    critical = sorted({float(point[axis]) for ring in rings for point in ring.coords})
    if len(critical) < 2:
        return MonotoneDecomposition((component,), (), ())
    minx, miny, maxx, maxy = component.bounds
    margin = max(maxx - minx, maxy - miny, 1.0)
    slabs = []
    estimated_atomic = 0
    for low, high in zip(critical, critical[1:]):
        if high - low <= 1e-12:
            slabs.append([])
            continue
        clip = (box(minx - margin, low, maxx + margin, high) if horizontal else
                box(low, miny - margin, high, maxy + margin))
        pieces = sorted(_polygons(component.intersection(clip)), key=lambda p: p.bounds)
        estimated_atomic += len(pieces)
        slabs.append(pieces)
    if not any(slabs):
        return MonotoneDecomposition((component,), (), ())

    nodes = []
    slab_nodes = []
    for pieces in slabs:
        indices = []
        for piece in pieces:
            indices.append(len(nodes))
            nodes.append(piece)
        slab_nodes.append(indices)
    parent = list(range(len(nodes)))
    def root(value):
        while parent[value] != value:
            parent[value] = parent[parent[value]]
            value = parent[value]
        return value
    adjacency = []
    for boundary_index in range(len(slab_nodes) - 1):
        left, right = slab_nodes[boundary_index], slab_nodes[boundary_index + 1]
        boundary = critical[boundary_index + 1]
        probe = (LineString([(minx - margin, boundary), (maxx + margin, boundary)]) if horizontal else
                 LineString([(boundary, miny - margin), (boundary, maxy + margin)]))
        local = []
        for a in left:
            for b in right:
                portal = nodes[a].boundary.intersection(nodes[b].boundary).intersection(probe)
                for line in _lines(portal):
                    if line.length > 1e-10:
                        local.append((a, b, line))
        degree_left = {a: sum(edge[0] == a for edge in local) for a in left}
        degree_right = {b: sum(edge[1] == b for edge in local) for b in right}
        for a, b, portal in local:
            if degree_left[a] == degree_right[b] == 1:
                parent[root(b)] = root(a)
            adjacency.append((a, b, portal))

    groups = defaultdict(list)
    for index, polygon in enumerate(nodes):
        groups[root(index)].append(polygon)
    roots = sorted(groups, key=lambda value: unary_union(groups[value]).bounds)
    root_to_cell = {value: index for index, value in enumerate(roots)}
    cells = tuple(unary_union(groups[value]) for value in roots)
    portal_records = {}
    for a, b, portal in adjacency:
        ca, cb = root_to_cell[root(a)], root_to_cell[root(b)]
        if ca == cb:
            continue
        key = (min(ca, cb), max(ca, cb))
        portal_records.setdefault(key, []).append(portal)
    portal_cells = tuple(sorted(portal_records))
    portals = tuple(unary_union(portal_records[key]) for key in portal_cells)
    return MonotoneDecomposition(cells, portals, portal_cells)


def _rectangle_chain(component, step, horizontal):
    minx, miny, maxx, maxy = component.bounds
    low, high = (miny, maxy) if horizontal else (minx, maxx)
    count = max(1, math.ceil((high - low) / step))
    levels = [low + (index + .5) * (high - low) / count for index in range(count)]
    coords = []
    for index, level in enumerate(levels):
        if horizontal:
            endpoints = [(minx, level), (maxx, level)]
        else:
            endpoints = [(level, miny), (level, maxy)]
        if index % 2:
            endpoints.reverse()
        coords.extend(endpoints if not coords else endpoints)
    return [LineString(coords)], count, max(0, count - 1)


def _portal_anchor(portal):
    line = max(_lines(portal), key=lambda item: item.length)
    point = line.interpolate(.5, normalized=True)
    return (point.x, point.y)


def _safe_route(polygon, start, end):
    """Find a short certified route within a cell, normally a direct segment."""
    rounded_fit = polygon.buffer(NC_GUARD_MM)
    def safe(a, b):
        return (polygon.buffer(1e-10).covers(LineString([a, b])) and
                rounded_fit.covers(_rounded_segment(a, b)))
    if safe(start, end):
        return [start, end]
    triangles = [triangle for triangle in triangulate(polygon)
                 if polygon.buffer(1e-10).covers(triangle)]
    containing_start = [i for i, triangle in enumerate(triangles)
                        if triangle.buffer(1e-9).covers(Point(start))]
    containing_end = {i for i, triangle in enumerate(triangles)
                      if triangle.buffer(1e-9).covers(Point(end))}
    if not containing_start or not containing_end:
        return None
    edges = defaultdict(list)
    edge_owner = {}
    for index, triangle in enumerate(triangles):
        coords = list(triangle.exterior.coords)[:-1]
        for a, b in zip(coords, coords[1:] + coords[:1]):
            key = tuple(sorted(((round(a[0], 10), round(a[1], 10)),
                                (round(b[0], 10), round(b[1], 10)))))
            if key in edge_owner:
                other = edge_owner[key]
                anchor = ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)
                edges[index].append((other, anchor))
                edges[other].append((index, anchor))
            else:
                edge_owner[key] = index
    queue = list(containing_start)
    parent = {node: (None, None) for node in queue}
    target = None
    for node in queue:
        if node in containing_end:
            target = node
            break
        for neighbor, anchor in edges[node]:
            if neighbor not in parent:
                parent[neighbor] = (node, anchor)
                queue.append(neighbor)
    if target is None:
        return None
    anchors = []
    while parent[target][0] is not None:
        previous, anchor = parent[target]
        anchors.append(anchor)
        target = previous
    route = [start, *reversed(anchors), end]
    index = 0
    while index + 2 < len(route):
        if safe(route[index], route[index + 2]):
            route.pop(index + 1)
        else:
            index += 1
    return route if all(safe(a, b) for a, b in zip(route, route[1:])) else None


def _cell_serpentine(cell, step, horizontal):
    minx, miny, maxx, maxy = cell.bounds
    low, high = (miny, maxy) if horizontal else (minx, maxx)
    count = max(1, math.ceil((high - low) / step))
    levels = [low + (index + .5) * (high - low) / count for index in range(count)]
    coords = []
    for index, level in enumerate(levels):
        probe = (LineString([(minx - 1, level), (maxx + 1, level)]) if horizontal else
                 LineString([(level, miny - 1), (level, maxy + 1)]))
        strokes = _lines(cell.intersection(probe))
        if not strokes:
            continue
        stroke = max(strokes, key=lambda item: item.length)
        lane = list(stroke.coords)
        if index % 2:
            lane.reverse()
        if coords and coords[-1] != lane[0]:
            route = _safe_route(cell, coords[-1], lane[0])
            if route is None:
                raise ValueError("Monotone cell lanes could not be connected")
            coords.extend(route[1:])
        coords.extend(lane if not coords else lane[1:])
    if len(coords) < 2:
        boundary = list(cell.exterior.coords)
        coords = boundary[:2]
    return coords, count


def _select_portal_forest(decomposition):
    """Choose a deterministic degree-two forest so no cell is recut."""
    count = len(decomposition.cells)
    parent = list(range(count))
    degree = [0] * count
    def root(value):
        while parent[value] != value:
            parent[value] = parent[parent[value]]
            value = parent[value]
        return value
    candidates = sorted(zip(decomposition.portal_cells, decomposition.portals),
                        key=lambda item: (item[0], -item[1].length))
    selected = []
    for (a, b), portal in candidates:
        if degree[a] >= 2 or degree[b] >= 2 or root(a) == root(b):
            continue
        parent[root(b)] = root(a)
        degree[a] += 1
        degree[b] += 1
        selected.append((a, b, portal))
    return selected


def _materialize_cell_trails(component, decomposition, step, horizontal):
    bases = []
    lane_count = 0
    for cell in decomposition.cells:
        coords, lanes = _cell_serpentine(cell, step, horizontal)
        bases.append(coords)
        lane_count += lanes
    selected = _select_portal_forest(decomposition)
    adjacency = defaultdict(list)
    for a, b, portal in selected:
        anchor = _portal_anchor(portal)
        adjacency[a].append((b, anchor))
        adjacency[b].append((a, anchor))
    trails = []
    seen = set()
    starts = [i for i in range(len(bases)) if len(adjacency[i]) <= 1]
    starts.extend(i for i in range(len(bases)) if i not in starts)
    for start in starts:
        if start in seen:
            continue
        order = []
        previous = None
        current = start
        entry = None
        while current is not None and current not in seen:
            seen.add(current)
            choices = [(neighbor, anchor) for neighbor, anchor in adjacency[current]
                       if neighbor != previous and neighbor not in seen]
            exit_anchor = choices[0][1] if choices else None
            order.append((current, entry, exit_anchor))
            if choices:
                previous, current, entry = current, choices[0][0], choices[0][1]
            else:
                current = None
        output = []
        valid = True
        for cell_index, entry_anchor, exit_anchor in order:
            cell = decomposition.cells[cell_index]
            options = []
            for base in (bases[cell_index], list(reversed(bases[cell_index]))):
                prefix = ([base[0]] if entry_anchor is None else
                          _safe_route(cell, entry_anchor, base[0]))
                suffix = ([base[-1]] if exit_anchor is None else
                          _safe_route(cell, base[-1], exit_anchor))
                if prefix is not None and suffix is not None:
                    prefix_length = LineString(prefix).length if len(prefix) > 1 else 0.0
                    suffix_length = LineString(suffix).length if len(suffix) > 1 else 0.0
                    options.append((prefix_length + suffix_length,
                                    prefix + base[1:] + suffix[1:]))
            if not options:
                valid = False
                break
            coords = min(options, key=lambda item: item[0])[1]
            if output and output[-1] == coords[0]:
                output.extend(coords[1:])
            else:
                output.extend(coords)
        if valid and len(output) > 1 and component.buffer(NC_GUARD_MM).covers(LineString(output)):
            trails.append(output)
        else:
            # Safety fallback is cell-local safe-Z, never scan-fragment output.
            trails.extend(bases[index] for index, _, _ in order)
    return trails, lane_count, len(selected)


def _stitch_cell_chains(chains, component, step, candidate_limit=24):
    """Join closed monotone cells through bounded, certified endpoint links."""
    if len(chains) < 2:
        return chains, 0, 0
    rounded_fit = component.buffer(NC_GUARD_MM)
    endpoints = [(tuple(chain[side]), index, side)
                 for index, chain in enumerate(chains) for side in (0, -1)]
    cell = max(step, 1e-9)
    buckets = defaultdict(list)
    for item in endpoints:
        point = item[0]
        buckets[(math.floor(point[0] / cell), math.floor(point[1] / cell))].append(item)
    candidates = set()
    max_ring = max(1, math.ceil(math.hypot(component.bounds[2] - component.bounds[0],
                                           component.bounds[3] - component.bounds[1]) / cell))
    for point, index, side in endpoints:
        found = []
        origin = (math.floor(point[0] / cell), math.floor(point[1] / cell))
        for ring in range(max_ring + 1):
            for dx in range(-ring, ring + 1):
                for dy in range(-ring, ring + 1):
                    if max(abs(dx), abs(dy)) != ring:
                        continue
                    for other_point, other_index, other_side in buckets.get((origin[0] + dx, origin[1] + dy), ()):
                        if other_index != index:
                            found.append((math.dist(point, other_point), index, side,
                                          other_index, other_side))
            if len(found) >= candidate_limit:
                break
        for candidate in sorted(found)[:candidate_limit]:
            _, a, a_side, b, b_side = candidate
            candidates.add((candidate[0], min(a, b), a_side if a < b else b_side,
                            max(a, b), b_side if a < b else a_side))

    parent = list(range(len(chains)))
    used = set()
    links = []
    failed = 0
    def root(value):
        while parent[value] != value:
            parent[value] = parent[parent[value]]
            value = parent[value]
        return value
    for _, a, a_side, b, b_side in sorted(candidates):
        if root(a) == root(b) or (a, a_side) in used or (b, b_side) in used:
            continue
        raw_segment = LineString([chains[a][a_side], chains[b][b_side]])
        segment = _rounded_segment(chains[a][a_side], chains[b][b_side])
        if not component.covers(raw_segment) or not rounded_fit.covers(segment):
            failed += 1
            continue
        parent[root(b)] = root(a)
        used.update(((a, a_side), (b, b_side)))
        links.append((a, a_side, b, b_side))

    # Recheck accepted links at materialization time.  This is deliberately
    # separate from candidate screening: endpoint orientation and NC rounding
    # are part of the materialized path contract.  A rejected link splits the
    # graph rather than invalidating otherwise safe cell chains.
    materialized_links = []
    for a, a_side, b, b_side in links:
        raw_segment = LineString([chains[a][a_side], chains[b][b_side]])
        rounded_segment = _rounded_segment(chains[a][a_side], chains[b][b_side])
        if component.covers(raw_segment) and rounded_fit.covers(rounded_segment):
            materialized_links.append((a, a_side, b, b_side))
        else:
            failed += 1
    links = materialized_links

    adjacency = defaultdict(list)
    for a, a_side, b, b_side in links:
        adjacency[a].append((b, a_side, b_side))
        adjacency[b].append((a, b_side, a_side))
    result = []
    seen = set()
    accepted_stitches = 0
    for start in range(len(chains)):
        if start in seen or len(adjacency[start]) == 2:
            continue
        coords = []
        path_indices = []
        previous = None
        current = start
        entry_side = None
        while current is not None:
            seen.add(current)
            path_indices.append(current)
            choices = [link for link in adjacency[current] if link[0] != previous]
            reversed_chain = (entry_side == -1 or
                              (entry_side is None and choices and choices[0][1] == 0))
            chain = list(chains[current])
            if reversed_chain:
                chain.reverse()
            if coords and coords[-1] != chain[0]:
                coords.append(chain[0])
            coords.extend(chain if not coords else chain[1:])
            if not choices:
                current = None
            else:
                nxt, exit_side, next_side = choices[0]
                actual_exit = 0 if reversed_chain else -1
                if exit_side != actual_exit:
                    raise ValueError("Endpoint stitching produced inconsistent chain orientation")
                previous, current, entry_side = current, nxt, next_side
        # Validate every emitted edge independently.  Whole-LineString checks
        # can obscure which optional stitch failed and used to abort the job.
        if all(component.covers(LineString([a, b])) and
               rounded_fit.covers(_rounded_segment(a, b))
               for a, b in zip(coords, coords[1:])):
            result.append(coords)
            accepted_stitches += max(0, len(path_indices) - 1)
        else:
            failed += sum(1 for a, b in zip(coords, coords[1:])
                          if not component.covers(LineString([a, b])) or
                          not rounded_fit.covers(_rounded_segment(a, b)))
            result.extend(chains[index] for index in path_indices)
    result.extend(chains[index] for index in range(len(chains)) if index not in seen)
    return result, accepted_stitches, failed


def _scan_component(component, step, horizontal):
    if _is_axis_rectangle(component):
        chains, lanes, connectors = _rectangle_chain(component, step, horizontal)
        return chains, lanes, connectors, 0, 0, 1, 0, 0

    decomposition = decompose_monotone_cells(component, horizontal)
    if decomposition.cells:
        lane_count = portal_connectors = 0
        try:
            trails, lane_count, portal_connectors = _materialize_cell_trails(
                component, decomposition, step, horizontal)
        except ValueError:
            trails = []
        chains = [LineString(coords) for coords in trails if len(coords) > 1]
        failed = sum(1 for chain in chains
                     if not component.buffer(NC_GUARD_MM).covers(chain))
        if chains and not failed:
            return (chains, lane_count, portal_connectors,
                    len(decomposition.portals), 0, len(decomposition.cells),
                    len(decomposition.portals), portal_connectors)

    minx, miny, maxx, maxy = component.bounds
    low, high = (miny, maxy) if horizontal else (minx, maxx)
    count = max(1, math.ceil((high - low) / step))
    levels = [low + (index + .5) * (high - low) / count for index in range(count)]
    prepared = prep(component)
    rounded_fit = component.buffer(NC_GUARD_MM)
    finished = []
    active = []
    lane_count = connector_count = 0
    split_merge_events = 0

    for level in levels:
        probe = (LineString([(minx - 1, level), (maxx + 1, level)]) if horizontal else
                 LineString([(level, miny - 1), (level, maxy + 1)]))
        strokes = _lines(component.intersection(probe))
        strokes.sort(key=lambda line: (line.bounds[0], line.bounds[1]))
        intervals = []
        for stroke in strokes:
            coords = list(stroke.coords)
            along = ((stroke.bounds[0], stroke.bounds[2]) if horizontal else
                     (stroke.bounds[1], stroke.bounds[3]))
            intervals.append((along[0], along[1], coords))
        lane_count += len(intervals)
        overlaps = [(old_index, new_index) for old_index, (old_lo, old_hi, _) in enumerate(active)
                    for new_index, (lo, hi, _) in enumerate(intervals)
                    if not (old_hi < lo - 1e-10 or hi < old_lo - 1e-10)]
        old_degree = [sum(a == index for a, _ in overlaps) for index in range(len(active))]
        new_degree = [sum(b == index for _, b in overlaps) for index in range(len(intervals))]
        split_merge_events += sum(value != 1 for value in old_degree + new_degree)

        next_active = []
        unused_active = set(range(len(active)))
        # Interval overlap is the monotone-cell adjacency relation.  Continue a
        # chain only when one of the two endpoint orientations gives a rounded,
        # exact-fit connector; otherwise start a new safe entry.
        for lo, hi, coords in intervals:
            best = None
            for active_index in tuple(unused_active):
                old_lo, old_hi, chain = active[active_index]
                if old_hi < lo - 1e-10 or hi < old_lo - 1e-10:
                    continue
                for oriented in (coords, list(reversed(coords))):
                    segment = LineString([chain[-1], oriented[0]])
                    if (prepared.covers(segment) and
                            rounded_fit.covers(_rounded_segment(chain[-1], oriented[0]))):
                        candidate = (segment.length, active_index, oriented)
                        if best is None or candidate[0] < best[0]:
                            best = candidate
            if best is None:
                next_active.append((lo, hi, list(coords)))
                continue
            _, active_index, oriented = best
            unused_active.remove(active_index)
            chain = active[active_index][2]
            if math.dist(chain[-1], oriented[0]) > 1e-10:
                chain.append(oriented[0])
                connector_count += 1
            chain.extend(oriented[1:])
            next_active.append((lo, hi, chain))
        finished.extend(active[index][2] for index in sorted(unused_active))
        active = next_active

    finished.extend(item[2] for item in active)
    finished = [coords for coords in finished if len(coords) > 1]
    finished, stitched, failed = _stitch_cell_chains(finished, component, step)
    return ([LineString(coords) for coords in finished], lane_count,
            connector_count + stitched, split_merge_events, failed, 0, 0, 0)


def plan_boustrophedon(fit, step, *, memory_budget_bytes=DEFAULT_MEMORY_BUDGET_BYTES):
    if (fit.is_empty or not fit.is_valid or not math.isfinite(step) or step <= 0
            or type(memory_budget_bytes) is not int or memory_budget_bytes <= 0):
        raise ValueError("Invalid boustrophedon fit, step, or memory budget")
    components = sorted(_polygons(fit), key=lambda polygon: polygon.bounds)
    candidates = []
    estimated_components = [{True: max(1, math.ceil((component.bounds[3] - component.bounds[1]) / step)),
                             False: max(1, math.ceil((component.bounds[2] - component.bounds[0]) / step))}
                            for component in components]
    cheapest_lanes = sum(min(value.values()) for value in estimated_components)
    estimated_bytes = cheapest_lanes * ESTIMATED_BYTES_PER_LANE
    if estimated_bytes > memory_budget_bytes:
        raise PlannerBudgetExceeded(
            f"estimated {estimated_bytes} bytes for {cheapest_lanes} lanes exceeds planner budget {memory_budget_bytes} bytes")
    chains = []
    lanes = connectors = split_merge_events = failed = 0
    cell_count = portal_count = portal_connector_count = 0
    component_orientations = []
    for component, estimates in zip(components, estimated_components):
        local_candidates = []
        orientations = sorted((True, False), key=lambda value: (estimates[value], not value))
        for horizontal in orientations:
            if local_candidates and local_candidates[0][0][0] == 1 and estimates[horizontal] > estimates[orientations[0]] * 4:
                continue
            (local, local_lanes, local_connectors, local_events, local_failed,
             local_cells, local_portals, local_portal_connectors) = _scan_component(
                component, step, horizontal)
            score = (len(local), sum(chain.length for chain in local),
                     sum(len(chain.coords) for chain in local), not horizontal)
            local_candidates.append((score, local, local_lanes, local_connectors,
                                     local_events, local_failed, local_cells, local_portals,
                                     local_portal_connectors, horizontal))
        (_, local, local_lanes, local_connectors, local_events, local_failed,
         local_cells, local_portals, local_portal_connectors, horizontal) = min(
            local_candidates, key=lambda item: item[0])
        chains.extend(local)
        lanes += local_lanes
        connectors += local_connectors
        split_merge_events += local_events
        failed += local_failed
        cell_count += local_cells
        portal_count += local_portals
        portal_connector_count += local_portal_connectors
        component_orientations.append('horizontal' if horizontal else 'vertical')
    if any(not fit.buffer(NC_GUARD_MM).covers(chain) for chain in chains):
        raise ValueError("Boustrophedon chain escaped exact cutter-fit space")
    orientation = component_orientations[0] if len(set(component_orientations)) == 1 else 'mixed'
    return BoustrophedonPlan(tuple(chains), len(components), lanes, connectors,
                             orientation, tuple(component_orientations),
                             split_merge_events, failed, cell_count, portal_count,
                             portal_connector_count)
