"""Unqualified inverted copper-free offline NC and geometry review; never machine-ready."""
import argparse
import json
import math
import heapq
import sys
import time
from pathlib import Path

from shapely import wkb
from shapely.affinity import scale
from shapely.geometry import LineString, Point, Polygon, box
from shapely.ops import unary_union
from shapely.strtree import STRtree
from grid_coverage_planner import plan_grid_coverage, plan_concentric_coverage
from topology_snake_planner import PlannerBudgetExceeded, plan_boustrophedon

PATTERN_REGISTRY = {
    'straight': 'occupancy_grid_distance_field',
    'snake': 'direct_topology_boustrophedon',
    'boustrophedon': 'direct_topology_boustrophedon',
    'concentric': 'concentric_offset_contours',
}


def _progress(phase, completed, total):
    print('PCB_PROGRESS ' + json.dumps(dict(phase=phase, completed=completed, total=total)),
          file=sys.stdout, flush=True)


def _polygons(geometry):
    if geometry.is_empty:
        return []
    if geometry.geom_type == 'Polygon':
        return [geometry]
    return [p for g in getattr(geometry, 'geoms', ()) for p in _polygons(g)]


def _lines(geometry):
    if geometry.is_empty:
        return []
    if geometry.geom_type == 'LineString':
        return [geometry] if geometry.length > 1e-8 else []
    return [line for part in geometry.geoms for line in _lines(part)] if hasattr(geometry, 'geoms') else []


def _sacrifice_larger_copper_for_blocked_gaps(copper, required_gap_mm, minimum_area_mm2):
    """Locally trim only the larger eligible copper island when no selected tool fits."""
    if minimum_area_mm2 <= 0 or required_gap_mm <= 0:
        return copper, Polygon(), 0
    components = sorted(_polygons(copper), key=lambda p: (-p.area, p.bounds))
    sacrificed = []
    touched = set()
    for left_index, left in enumerate(components):
        for right_index in range(left_index + 1, len(components)):
            right = components[right_index]
            gap = left.distance(right)
            if gap <= 1e-9 or gap >= required_gap_mm - 1e-9:
                continue
            if left.area > right.area + 1e-9:
                larger_index, larger, smaller = left_index, left, right
            elif right.area > left.area + 1e-9:
                larger_index, larger, smaller = right_index, right, left
            else:
                larger_index, larger, smaller = min(
                    ((left_index, left, right), (right_index, right, left)),
                    key=lambda item: item[1].bounds)
            if larger.area < minimum_area_mm2:
                continue
            local_trim = larger.intersection(smaller.buffer(required_gap_mm, join_style=2))
            if local_trim.area <= 1e-9:
                continue
            sacrificed.append(local_trim)
            touched.add(larger_index)
    sacrifice = unary_union(sacrificed) if sacrificed else Polygon()
    return copper.difference(sacrifice), sacrifice, len(touched)


class _EndpointIndex:
    """Static global endpoint STRtree with cheap deterministic tombstones."""

    BYTES_PER_ENDPOINT = 96

    def __init__(self, paths, fit=None):
        self._points = []
        self._records = []
        self._active = set(range(len(paths)))
        self._groups = None
        if fit is not None:
            components = _polygons(fit)
            component_tree = STRtree(components) if components else None
            self._groups = []
            for path in paths:
                probe = Point(path.coords[0])
                matches = (() if component_tree is None else component_tree.query(probe))
                self._groups.append(min((int(i) for i in matches
                                         if components[int(i)].buffer(.00008).covers(probe)),
                                        default=-1))
        for path_id, path in enumerate(paths):
            coords = path.coords
            orientations = (False,) if path.is_ring else (False, True)
            for reverse in orientations:
                start = coords[-1] if reverse else coords[0]
                self._points.append(Point(start))
                self._records.append((path_id, reverse, tuple(start)))
        self._tree = STRtree(self._points) if self._points else None
        self.estimated_bytes = len(self._points) * self.BYTES_PER_ENDPOINT

    def remove(self, path_id):
        self._active.discard(path_id)

    def group(self, path_id):
        groups = self._groups
        return None if groups is None else groups[path_id]

    def nearest(self, endpoint, *, limit=16, group=None):
        if self._tree is None or not self._active or limit <= 0:
            return []
        query = Point(endpoint)
        groups = self._groups

        nearest_index = int(self._tree.nearest(query))
        radius = max(query.distance(self._points[nearest_index]), 1e-9)
        candidates = []
        # Expand until the exact kth distance is enclosed. Tombstoned endpoints
        # remain in the immutable tree but never survive the active-ID filter.
        for _ in range(64):
            indices = self._tree.query(query.buffer(radius, cap_style='square'))
            candidates = []
            for index in indices:
                path_id, reverse, start = self._records[int(index)]
                if (path_id in self._active
                        and (group is None or groups is not None and groups[path_id] == group)):
                    distance2 = (endpoint[0] - start[0]) ** 2 + (endpoint[1] - start[1]) ** 2
                    candidates.append((distance2, path_id, reverse, start))
            candidates.sort(key=lambda item: (item[0], item[1], item[2]))
            if len(candidates) >= limit:
                kth_distance = math.sqrt(candidates[limit - 1][0])
                if radius >= kth_distance:
                    return candidates[:limit]
                radius = max(radius * 2, kth_distance)
            else:
                radius *= 2
        return candidates[:limit]


class _RapidRouter:
    """Bounded, cached safe-height preview routing inside cutter-fit space."""

    def __init__(self, fit, *, obstacles=None, candidate_cap=32, predicate_cap=512, deadline_s=.05):
        self.fit = fit
        self.candidate_cap = candidate_cap
        self.predicate_cap = predicate_cap
        self.deadline_s = deadline_s
        self.cache = {}
        self.fallback_count = 0
        self.predicate_checks = 0
        self.obstacles = []
        obstacle_geometry = (box(*fit.bounds).difference(fit) if obstacles is None else obstacles)
        for obstacle in _polygons(obstacle_geometry):
            guarded = obstacle.buffer(.00015, join_style=2)
            self.obstacles.append((guarded.bounds, guarded,
                                   tuple(guarded.exterior.coords)[:-1]))
        self._obstacle_shapes = [item[1] for item in self.obstacles]
        self._index = STRtree(self._obstacle_shapes) if self._obstacle_shapes else None

    @staticmethod
    def _key(point):
        return round(point[0], 3), round(point[1], 3)

    def _clear(self, segment):
        if self._index is None:
            return True
        return not any(segment.intersects(self._obstacle_shapes[int(index)])
                       for index in self._index.query(segment))

    def route(self, start, end):
        direct = LineString([start, end])
        intersects_obstacle = not self._clear(direct)
        if not intersects_obstacle:
            return [end]
        key = (self._key(start), self._key(end))
        if key not in self.cache:
            self.cache[key] = tuple(self._detour(start, end, direct))
        return list(self.cache[key])

    def _detour(self, start, end, direct):
        deadline = time.monotonic() + self.deadline_s
        minx, miny, maxx, maxy = direct.bounds
        candidates = []
        for bounds, obstacle, vertices in self.obstacles:
            if bounds[2] < minx or bounds[0] > maxx or bounds[3] < miny or bounds[1] > maxy:
                continue
            if not direct.intersects(obstacle):
                continue
            epsilon = .0002
            cx, cy = obstacle.centroid.coords[0]
            for vx, vy in vertices:
                dx, dy = vx - cx, vy - cy
                scale_out = epsilon / max(math.hypot(dx, dy), epsilon)
                candidates.append((vx + dx * scale_out, vy + dy * scale_out))
        candidates = sorted(dict.fromkeys(candidates),
                            key=lambda point: (direct.distance(Point(point)), point))[:self.candidate_cap]
        nodes = [start, end, *candidates]
        graph = [[] for _ in nodes]
        checks = 0
        for i, a in enumerate(nodes):
            for j in range(i + 1, len(nodes)):
                if checks >= self.predicate_cap or time.monotonic() >= deadline:
                    break
                checks += 1
                self.predicate_checks += 1
                segment = LineString([a, nodes[j]])
                if self._clear(segment):
                    graph[i].append((segment.length, j))
                    graph[j].append((segment.length, i))
            if checks >= self.predicate_cap or time.monotonic() >= deadline:
                break
        distances = [math.inf] * len(nodes); distances[0] = 0
        previous = [None] * len(nodes); queue = [(0, 0)]
        while queue and time.monotonic() < deadline:
            distance, node = heapq.heappop(queue)
            if distance != distances[node]:
                continue
            if node == 1:
                break
            for cost, neighbor in graph[node]:
                candidate = distance + cost
                if candidate < distances[neighbor]:
                    distances[neighbor] = candidate; previous[neighbor] = node
                    heapq.heappush(queue, (candidate, neighbor))
        if not math.isfinite(distances[1]):
            # Deterministic two-leg fallback around one local obstacle vertex.
            for bounds, obstacle, vertices in self.obstacles:
                if direct.intersects(obstacle):
                    epsilon = .0002
                    cx, cy = obstacle.centroid.coords[0]
                    corners = []
                    for vx, vy in vertices:
                        dx, dy = vx - cx, vy - cy
                        scale_out = epsilon / max(math.hypot(dx, dy), epsilon)
                        corners.append((vx + dx * scale_out, vy + dy * scale_out))
                    for corner in sorted(corners, key=lambda p: math.dist(start, p) + math.dist(p, end)):
                        if (self.fit.covers(LineString([start, corner]))
                                and self.fit.covers(LineString([corner, end]))):
                            return [corner, end]
            # Retain the original safe-height jog and report that avoidance was
            # not proven; this does not authorize a cut-depth connector.
            self.fallback_count += 1
            return [end]
        route = []
        node = 1
        while node:
            route.append(nodes[node]); node = previous[node]
        return list(reversed(route))


def _safe_rapid_route(fit, start, end):
    return _RapidRouter(fit).route(start, end)


def _isolation_contours(component, requested, step):
    """Return distinct boundary-inward lanes that remain in exact tool-fit space."""
    paths = []
    kinds = []
    for index in range(requested):
        inset = component.buffer(-index * step, join_style=2) if index else component
        rings = []
        for polygon in _polygons(inset):
            rings.append(LineString(polygon.exterior.coords))
            rings.extend(LineString(ring.coords) for ring in polygon.interiors)
        # A contour level is achieved only when at least one non-degenerate ring survives.
        rings = [ring for ring in rings if ring.length > 1e-8 and component.buffer(.00008).covers(ring)]
        if not rings:
            break
        paths.extend(rings)
        kinds.extend(['wall' if index == 0 else 'isolation'] * len(rings))
    achieved = len({kind_index for kind_index in range(requested)
                    if component.buffer(-kind_index * step, join_style=2).area > 1e-10})
    achieved = min(achieved, requested)
    return paths, kinds, achieved


def _medial_lane(component, horizontal):
    """Return a deterministic cross-section midpoint lane inside a narrow fit corridor."""
    minx, miny, maxx, maxy = component.bounds
    low, high = (minx, maxx) if horizontal else (miny, maxy)
    span = high - low
    if span <= 1e-8:
        return None
    # Include boundary-vertex stations plus a bounded uniform sample so tapered
    # and curved corridors follow the local medial axis rather than a bbox axis.
    stations = {low + span * index / 128 for index in range(1, 128)}
    rings = [component.exterior, *component.interiors]
    stations.update((x if horizontal else y) for ring in rings for x, y in ring.coords
                    if low + 1e-8 < (x if horizontal else y) < high - 1e-8)
    points = []
    for station in sorted(stations):
        probe = (LineString([(station, miny - 1), (station, maxy + 1)]) if horizontal else
                 LineString([(minx - 1, station), (maxx + 1, station)]))
        runs = _lines(component.intersection(probe))
        if len(runs) != 1:
            return None
        run = runs[0]
        a, b = run.coords[0], run.coords[-1]
        points.append(((a[0] + b[0]) / 2, (a[1] + b[1]) / 2))
    lane = LineString(points)
    rounded = LineString([(round(x, 4), round(y, 4)) for x, y in lane.coords])
    return lane if lane.length > 1e-8 and component.buffer(.00008).covers(rounded) else None


def _corridor_cross_width(component, horizontal):
    """Measure the maximum cutter-center cross width along the corridor."""
    minx, miny, maxx, maxy = component.bounds
    low, high = (minx, maxx) if horizontal else (miny, maxy)
    widths = []
    for index in range(1, 128):
        station = low + (high - low) * index / 128
        probe = (LineString([(station, miny - 1), (station, maxy + 1)]) if horizontal else
                 LineString([(minx - 1, station), (maxx + 1, station)]))
        runs = _lines(component.intersection(probe))
        if len(runs) != 1:
            return math.inf
        widths.append(runs[0].length)
    return max(widths, default=math.inf)


def _local_fill_regions(component):
    """Partition at wall vertices; orient cells by local corridor run lengths."""
    rings = [component.exterior, *component.interiors]
    xs = sorted({x for ring in rings for x, _ in ring.coords})
    ys = sorted({y for ring in rings for _, y in ring.coords})
    # Dense artwork makes the Cartesian vertex grid quadratic; use one
    # component-wide sweep instead of spending minutes probing tiny cells.
    if (len(xs) - 1) * (len(ys) - 1) > 4096:
        bounds = component.bounds
        orientation = 'vertical' if bounds[3] - bounds[1] > bounds[2] - bounds[0] else 'horizontal'
        return [(component, orientation)]
    horizontal, vertical = [], []
    for left, right in zip(xs, xs[1:]):
        for bottom, top in zip(ys, ys[1:]):
            cell = component.intersection(box(left, bottom, right, top))
            if cell.is_empty or cell.area < 1e-10:
                continue
            x, y = (left + right) / 2, (bottom + top) / 2
            h = max((p.length for p in _lines(component.intersection(
                LineString([(xs[0] - 1, y), (xs[-1] + 1, y)]))) if p.distance(cell.centroid) < (top-bottom)/2 + 1e-7), default=0)
            v = max((p.length for p in _lines(component.intersection(
                LineString([(x, ys[0] - 1), (x, ys[-1] + 1)]))) if p.distance(cell.centroid) < (right-left)/2 + 1e-7), default=0)
            (vertical if v > h else horizontal).append(cell)
    return [(unary_union(cells), orientation) for cells, orientation in
            ((horizontal, 'horizontal'), (vertical, 'vertical')) if cells]


def plan(board, copper_by_side, tools, *, strategy='straight', overlap_percent=30,
         margin_mm=0, tolerance_mm=0, min_area_mm2=1, fixture=None,
         cut_depth_mm=-0.1, max_depth_mm=0.1, progress=None,
         selected_side=None, isolation_contour_count=1,
         sacrificial_copper_min_area_mm2=0,
         planner_memory_budget_bytes=4 * 1024**3):
    """Return WKB geometry metadata only; tools are descending nominal diameters in mm.

    Geometry is in artwork coordinates, independently for each side. No entry,
    fixture-height, Z transit or machine-coordinate qualification is implied.
    """
    tools = sorted(tools, reverse=True)
    numbers = [*tools, overlap_percent, margin_mm, tolerance_mm, min_area_mm2,
               sacrificial_copper_min_area_mm2,
               cut_depth_mm, max_depth_mm]
    if (not tools or any(not isinstance(n, (float, int)) or not math.isfinite(n) for n in numbers)
            or any(d <= 0 for d in tools) or not 0 <= overlap_percent < 100
            or min(margin_mm, tolerance_mm, sacrificial_copper_min_area_mm2) < 0 or min_area_mm2 <= 0
            or cut_depth_mm >= 0 or max_depth_mm <= 0 or strategy not in PATTERN_REGISTRY
            or type(isolation_contour_count) is not int or not 1 <= isolation_contour_count <= 8
            or selected_side not in (None, 'top', 'bottom')
            or type(planner_memory_budget_bytes) is not int or planner_memory_budget_bytes <= 0
            or board.is_empty or not board.is_valid or fixture is not None and not fixture.is_valid):
        raise ValueError('Invalid preview geometry or settings')
    if any(c is None or not c.is_valid for c in copper_by_side.values()):
        raise ValueError('Missing or invalid composite copper')
    depths = [-min((i + 1) * max_depth_mm, abs(cut_depth_mm))
              for i in range(math.ceil(abs(cut_depth_mm) / max_depth_mm))]
    result = {'status': 'ungeprüft – nur Vorschau', 'machine_ready': False,
              'artifact_type': 'offline_review_nc_unverified', 'strategy': strategy,
              'depths_mm': depths, 'isolation_contour_count': isolation_contour_count,
              'memory_limit_bytes': planner_memory_budget_bytes * 2,
              'planner_memory_budget_bytes': planner_memory_budget_bytes, 'sides': {}}
    for side, copper in copper_by_side.items():
        if selected_side is not None and side != selected_side:
            continue
        if progress: progress('side_' + side, 0, len(tools))
        if side not in ('top', 'bottom'):
            raise ValueError('Unknown board side')
        adjusted_copper, sacrificial_copper, sacrificed_components = _sacrifice_larger_copper_for_blocked_gaps(
            copper, tools[-1] + tolerance_mm + 2 * margin_mm, sacrificial_copper_min_area_mm2)
        free = board.difference(adjusted_copper.buffer(margin_mm))
        if fixture is not None:
            free = free.difference(fixture)
        previous_sweep = Polygon()
        passes = []
        largest_diameter = tools[0]
        for diameter in tools:
            radius = (diameter + tolerance_mm) / 2
            centers = free.buffer(-radius)
            step = (diameter + tolerance_mm) * (1 - overlap_percent / 100)
            # Only plan the residual not already reached by the prior effective sweep.
            residual = free.difference(previous_sweep)
            paths = []
            path_kinds = []
            orientations = []
            topology_reports = []
            contour_reports = []
            if progress: progress('components_' + side, 0, 0)  # indivisible GEOS operation
            components = _polygons(centers.intersection(residual.buffer(radius)))
            if progress: progress('components_' + side, 0, len(components))
            for component_index, component in enumerate(components, 1):
                bounds = component.bounds
                width, height = bounds[2] - bounds[0], bounds[3] - bounds[1]
                narrow_channel = min(width, height) <= 3 * step and max(width, height) >= 3 * min(width, height)
                # The broad-area threshold must not discard a long, reachable
                # fine-tool corridor merely because its area is small.
                if component.intersection(residual).area < min_area_mm2 and not narrow_channel:
                    continue
                # Fine tools may extend isolation into tool-fit trace corridors,
                # but never raster-clear broad residual area.
                if diameter != largest_diameter and not narrow_channel:
                    continue
                # The long axis minimizes scanline starts on narrow trace channels.
                orientation = ('vertical' if bounds[3] - bounds[1] > bounds[2] - bounds[0]
                               else 'horizontal')
                if narrow_channel:
                    horizontal = orientation == 'horizontal'
                    medial = (_medial_lane(component, horizontal)
                              if _corridor_cross_width(component, horizontal) < step - 1e-9 else None)
                    if medial is not None:
                        component_paths, component_kinds, achieved = [medial], ['isolation'], 1
                        contour_mode = 'medial_single_lane'
                    else:
                        component_paths, component_kinds, achieved = _isolation_contours(
                            component, isolation_contour_count, step)
                        contour_mode = 'boundary_offsets'
                    paths.extend(component_paths)
                    path_kinds.extend(component_kinds)
                    contour_reports.append({
                        'component': component_index,
                        'requested': isolation_contour_count,
                        'achieved': achieved,
                        'mode': contour_mode,
                        'spacing_mm': step,
                        'omissions': ([] if achieved == isolation_contour_count else
                                      [f'tool_fit_topology_allows_only_{achieved}_of_{isolation_contour_count}'])})
                else:
                    if strategy in ('snake', 'boustrophedon'):
                        # Preserve the certified perimeter as an explicit wall.
                        # The direct scan planner only emits infill chains; without
                        # these rings the half-step scan leaves edge/corner stock
                        # and loses PATH WALL semantics in the review NC.
                        wall_paths = [LineString(component.exterior.coords),
                                      *(LineString(ring.coords) for ring in component.interiors)]
                        coverage = plan_boustrophedon(
                            component, step, memory_budget_bytes=planner_memory_budget_bytes)
                        paths.extend(wall_paths)
                        path_kinds.extend(['wall'] * len(wall_paths))
                        paths.extend(coverage.chains)
                        path_kinds.extend(['infill'] * len(coverage.chains))
                        orientations.append(coverage.orientation)
                        topology_reports.append({
                            'component': component_index,
                            'fit_component_count': coverage.component_count,
                            'wall_count': len(wall_paths),
                            'boustrophedon_chain_count': len(coverage.chains),
                            'lane_count': coverage.lane_count,
                            'interval_split_merge_events': coverage.split_merge_events,
                            'failed_rounded_connectors': coverage.failed_rounded_connectors,
                            'certified_connector_count': coverage.connector_count,
                            'orientation': coverage.orientation,
                            'component_orientations': list(coverage.component_orientations),
                        })
                    else:
                        coverage = (plan_concentric_coverage if strategy == 'concentric'
                                    else plan_grid_coverage)(component, diameter + tolerance_mm, step, lane_kind='infill')
                        paths.extend(coverage.paths)
                        path_kinds.extend(coverage.path_kinds)
                        if strategy != 'concentric':
                            orientations.extend(['horizontal', 'vertical'] if component.area / max((bounds[2]-bounds[0])*(bounds[3]-bounds[1]), 1e-9) < .72 else [orientation])
                if progress and (component_index % 8 == 0 or component_index == len(components)):
                    progress('components_' + side, component_index, len(components))
            if progress: progress('sweep_' + side, 0, 0)  # indivisible union
            swept = unary_union([p.buffer(radius, quad_segs=32) for p in paths]).intersection(free) if paths else Polygon()
            effective = swept.difference(previous_sweep)
            previous_sweep = previous_sweep.union(swept)
            passes.append({'tool_diameter_mm': diameter, 'effective_area_mm2': effective.area,
                           'residual_area_mm2': free.difference(previous_sweep).area,
                           'known_omitted_area_mm2': free.difference(previous_sweep).area,
                           'planner': PATTERN_REGISTRY[strategy],
                           'chain_count': len(paths),
                           'lane_spacing_mm': step if diameter == largest_diameter else None,
                           'component_orientations': orientations,
                           'topology_metrics': topology_reports,
                           'paths_wkb_hex': [wkb.dumps(p).hex() for p in paths],
                           'path_kinds': path_kinds,
                           'isolation_contours': contour_reports,
                           'tool_fit_wkb_hex': wkb.dumps(centers).hex(),
                           'rapid_obstacles_wkb_hex': wkb.dumps(board.difference(centers)).hex(),
                           'wall_count': len(components),
                           'effective_sweep_wkb_hex': wkb.dumps(effective).hex(),
                           'omission_reason': ('no_selected_tool_can_cover_remainder'
                                               if diameter == tools[-1] and free.difference(previous_sweep).area > 1e-9
                                               else None)})
            if progress: progress('side_' + side, len(passes), len(tools))
        result['sides'][side] = {'free_area_mm2': free.area, 'passes': passes,
                                 'sacrificial_copper_wkb_hex': wkb.dumps(sacrificial_copper).hex(),
                                 'sacrificial_copper_area_mm2': sacrificial_copper.area,
                                 'sacrificial_copper_component_count': sacrificed_components,
                                 'sacrificial_copper_min_area_mm2': sacrificial_copper_min_area_mm2,
                                 'rapid_obstacles_wkb_hex': wkb.dumps(board.intersection(adjusted_copper)).hex()}
    return result


def plan_from_gerbers(source, tools, *, progress=None, **settings):
    """Composite dark/clear Gerber artwork using the existing read-only parser."""
    from tempfile import TemporaryDirectory
    from gerbonara import GerberFile
    from pcb_cam_mask import source_files, select, outline_contour, copper_geometry
    with TemporaryDirectory() as scratch:
        files = source_files(Path(source), Path(scratch))
        if progress: progress('input_files', len(files), len(files))
        board = Polygon(outline_contour(GerberFile.open(select(files, '.gko'))))
        layers = {}
        for side, extension in [('top', '.gtl'), ('bottom', '.gbl')]:
            file = select(files, extension, required=False)
            if file:
                parsed = GerberFile.open(file)
                if progress: progress('gerber_' + side, 0, len(parsed.objects))
                class Reporter:
                    def update(self, phase, completed, total):
                        if progress: progress('gerber_' + side, completed, total)
                copper = copper_geometry(parsed, Reporter() if progress else None)
                if side == 'bottom':
                    copper = scale(copper, xfact=-1, yfact=1,
                                   origin=((board.bounds[0] + board.bounds[2]) / 2, 0))
                layers[side] = copper
        if not layers:
            raise ValueError('No copper layers')
        return plan(board, layers, tools, progress=progress, **settings)


def export_review(result, output, *, safe_z_mm=3, feed_mm_min=220, plunge_feed_mm_min=40, progress=None, nc_only=False):
    """Write per-side offline review NC plus vector JSON. No fixture/entry certification."""
    if Path(output).suffix.lower() != '.json':
        raise ValueError('Output must be a JSON review manifest')
    if (not all(math.isfinite(v) and v > 0 for v in (safe_z_mm, feed_mm_min, plunge_feed_mm_min))
            or safe_z_mm > 30 or feed_mm_min > 750 or plunge_feed_mm_min > 500):
        raise ValueError('Invalid review feed or retract')
    depths = result['depths_mm']
    if not depths or any(not math.isfinite(d) or not -10 <= d < 0 for d in depths):
        raise ValueError('Invalid depth')
    target = Path(output)
    vectors = {'status': 'UNVERIFIED OFFLINE REVIEW ONLY; NO MACHINE START',
               'machine_ready': False, 'strategy': result['strategy'],
               'memory_limit_bytes': result.get('memory_limit_bytes', 8 * 1024**3),
               'planner_memory_budget_bytes': result.get('planner_memory_budget_bytes', 4 * 1024**3),
               'sides': {}, 'nc_files': {}}
    rendered = {}
    for side, data in result['sides'].items():
        if side not in ('top', 'bottom'):
            raise ValueError('Invalid side')
        wall, infill = [], []
        logical_entries = detour_waypoints = endpoint_index_peak_bytes = 0
        lines = ['(UNVERIFIED OFFLINE REVIEW ONLY - DO NOT RUN ON MACHINE)',
                 '(NO FIXTURE ENTRY OR MACHINE COORDINATE AUDIT)',
                 f'(SIDE {side.upper()} - INDEPENDENT FILE; MANUAL SETUP NOT VERIFIED)',
                 'G21 G90 G17 G94', f'G0 Z{safe_z_mm:.4f}']
        for index, stage in enumerate(data['passes']):
            diameter = stage['tool_diameter_mm']
            if not math.isfinite(diameter) or not .01 <= diameter <= 20:
                raise ValueError('Invalid tool diameter')
            paths = [wkb.loads(bytes.fromhex(raw)) for raw in stage['paths_wkb_hex']]
            path_kinds = stage.get('path_kinds', ['infill'] * len(paths))
            if len(path_kinds) != len(paths):
                raise ValueError('Path semantics do not match serialized geometry')
            if not paths:
                continue
            lines += [f'(TOOL {index + 1} DIAMETER {diameter:.4f} MM - MANUAL CHANGE REQUIRED)',
                      'M5', f'G0 Z{safe_z_mm:.4f}', f'(VERIFY TOOL {index + 1} BEFORE REVIEW; NO AUTOMATIC CHANGE)']
            fit = wkb.loads(bytes.fromhex(stage['tool_fit_wkb_hex']))
            # Route safe-Z review jogs around actual composited same-side copper.
            # Tool-fit exclusion remains available only for legacy/synthetic data.
            raw_obstacles = data.get('rapid_obstacles_wkb_hex') or stage.get('rapid_obstacles_wkb_hex')
            rapid_router = _RapidRouter(fit, obstacles=(wkb.loads(bytes.fromhex(raw_obstacles))
                                                        if raw_obstacles else None))
            certified = fit  # exact tool-fit space; serialized links checked below
            for depth in depths:
                remaining = {path_id: (path, path_kinds[path_id]) for path_id, path in enumerate(paths)}
                endpoint_index = _EndpointIndex(paths, fit)
                endpoint_index_peak_bytes = max(endpoint_index_peak_bytes, endpoint_index.estimated_bytes)
                planned_edges = {tuple(sorted(((round(a[0], 4), round(a[1], 4)),
                                               (round(b[0], 4), round(b[1], 4)))))
                                 for path in paths for a, b in zip(path.coords, list(path.coords)[1:])}
                used_edges = set()
                endpoint = None
                endpoint_group = None
                completed = 0
                if progress: progress('links_' + side, 0, len(paths))
                rounded_fit = fit.buffer(.00008) if len(paths) > 1 else fit
                while remaining:
                    choice = None
                    if endpoint is not None:
                        # Query globally: input ordering must not hide a safe nearby
                        # continuation behind an arbitrary first-N window.
                        for _, path_id, reverse, start in endpoint_index.nearest(
                                endpoint, limit=16, group=endpoint_group):
                            link = LineString([endpoint, start])
                            rounded = LineString([tuple(round(v, 4) for v in xy) for xy in (endpoint, start)])
                            link_key = tuple(sorted(tuple(point) for point in rounded.coords))
                            if (link_key not in planned_edges and link_key not in used_edges
                                    and certified.covers(link) and rounded_fit.covers(rounded)):
                                choice = (path_id, reverse)
                                break
                    path_id, reverse = choice if choice is not None else (min(remaining), False)
                    path, path_kind = remaining.pop(path_id)
                    endpoint_group = endpoint_index.group(path_id)
                    endpoint_index.remove(path_id)
                    coords = list(path.coords)
                    if reverse:
                        coords.reverse()
                    if len(coords) < 2 or any(not all(math.isfinite(v) and -10000 <= v <= 10000 for v in xy) for xy in coords):
                        raise ValueError('Invalid path coordinates')
                    if not nc_only and depth == depths[-1]:
                        (wall if path_kind in ('wall', 'isolation') else infill).append([[x, y] for x, y in coords])
                    lines.append('(PATH ' + path_kind.upper() + ')')
                    x, y = coords[0]
                    if choice is None:
                        logical_entries += 1
                        lines.append(f'G0 Z{safe_z_mm:.4f}')
                        route = ([coords[0]] if endpoint is None else
                                 rapid_router.route(endpoint, coords[0]))
                        detour_waypoints += max(0, len(route) - 1)
                        lines.extend(f'G0 X{rx:.4f} Y{ry:.4f}' for rx, ry in route)
                        lines.append(f'G1 Z{depth:.4f} F{plunge_feed_mm_min:.3f}')
                    elif math.dist(endpoint, (x, y)) > 1e-8:
                        lines.append(f'G1 X{x:.4f} Y{y:.4f} F{feed_mm_min:.3f}')
                        used_edges.add(tuple(sorted(((round(endpoint[0], 4), round(endpoint[1], 4)),
                                                     (round(x, 4), round(y, 4))))))
                    lines.extend(f'G1 X{px:.4f} Y{py:.4f} F{feed_mm_min:.3f}' for px, py in coords[1:])
                    endpoint = coords[-1]
                    completed += 1
                    if progress and (completed % 64 == 0 or not remaining):
                        progress('links_' + side, completed, len(paths))
                lines.append(f'G0 Z{safe_z_mm:.4f}')
        lines += ['G0 Z%.4f' % safe_z_mm, 'M5', 'M2']
        nc = target.with_name(target.stem + '_' + side + '.nc')
        rendered[side] = (nc, chr(10).join(lines) + chr(10))
        entry_metrics = {'logical_entries': logical_entries,
                         'rapid_detour_waypoints': detour_waypoints,
                         'g0_xy_commands': logical_entries + detour_waypoints,
                         'endpoint_index_peak_estimated_bytes': endpoint_index_peak_bytes}
        vectors['sides'][side] = ({'wall': wall, 'infill': infill,
                                   'omitted_area_mm2': data['passes'][-1]['residual_area_mm2'] if data['passes'] else data['free_area_mm2'],
                                   'passes': data['passes'], **entry_metrics} if not nc_only else entry_metrics)
        vectors['nc_files'][side] = str(nc)
    # Validate every side before writing any side.
    for nc, text in rendered.values():
        nc.write_text(text, encoding='ascii')
        if progress: progress('nc_files', len([p for p, _ in rendered.values() if p.exists()]), len(rendered))
    target.write_text(json.dumps(vectors, indent=2), encoding='utf-8')
    if progress: progress('manifest', 1, 1)
    return vectors


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source')
    parser.add_argument('output', help='JSON review manifest; per-side offline .nc alongside')
    parser.add_argument('--safe-z-mm', type=float, default=3)
    parser.add_argument('--feed-mm-min', type=float, default=220)
    parser.add_argument('--plunge-feed-mm-min', type=float, default=40)
    parser.add_argument('--tool-dia', type=float, action='append', required=True)
    parser.add_argument('--strategy', choices=sorted(PATTERN_REGISTRY), default='straight')
    parser.add_argument('--overlap-percent', type=float, default=30)
    parser.add_argument('--isolation-contour-count', type=int, choices=range(1, 9), default=1)
    parser.add_argument('--margin-mm', type=float, default=0)
    parser.add_argument('--tolerance-mm', type=float, default=0)
    parser.add_argument('--min-area-mm2', type=float, default=1)
    parser.add_argument('--sacrificial-copper-min-area-mm2', type=float, default=0,
                        help='Review-only: locally shrink only the larger copper island to admit the smallest tool')
    parser.add_argument('--cut-depth-mm', type=float, default=-0.1)
    parser.add_argument('--max-depth-mm', type=float, default=0.1)
    parser.add_argument('--selected-side', choices=['top', 'bottom'])
    parser.add_argument('--nc-only', action='store_true', help='Compact NC-only review manifest')
    parser.add_argument('--memory-limit-bytes', type=int, default=8 * 1024**3,
                        help='Host Job Object aggregate cap; planner uses half as materialization budget')
    args = parser.parse_args()
    from memory_guard import start_rss_guard
    start_rss_guard(args.memory_limit_bytes)
    if Path(args.output).suffix.lower() != '.json':
        parser.error('Only JSON geometry preview output is allowed')
    result = plan_from_gerbers(args.source, args.tool_dia, progress=_progress, strategy=args.strategy,
                               overlap_percent=args.overlap_percent, margin_mm=args.margin_mm,
                               tolerance_mm=args.tolerance_mm, min_area_mm2=args.min_area_mm2,
                               sacrificial_copper_min_area_mm2=args.sacrificial_copper_min_area_mm2,
                               isolation_contour_count=args.isolation_contour_count,
                               cut_depth_mm=args.cut_depth_mm, max_depth_mm=args.max_depth_mm,
                               planner_memory_budget_bytes=args.memory_limit_bytes // 2,
                               selected_side=args.selected_side)
    export_review(result, args.output, progress=_progress, safe_z_mm=args.safe_z_mm,
                  feed_mm_min=args.feed_mm_min, plunge_feed_mm_min=args.plunge_feed_mm_min, nc_only=args.nc_only)


if __name__ == '__main__':
    main()
