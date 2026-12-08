"""Versioned, board-mm vector inspection export. Not machine simulation."""
import json
import math
import re
import zipfile
from pathlib import Path
from gerbonara import GerberFile
from shapely.geometry import Polygon, LineString, Point, box
from shapely.geometry.polygon import orient
from shapely.strtree import STRtree
from shapely.ops import unary_union
from pcb_cam_mask import copper_geometry, boundary_lines
from interactive_preview import mask_geometry


def _rings(path):
    geometry = copper_geometry(GerberFile.open(path))
    # Nonzero winding preserves overlapping islands while negative rings cut
    # only their own holes; EvenOdd cancels nested but independently dark pads.
    parts = list(geometry.geoms) if hasattr(geometry, 'geoms') else [geometry]
    rings = []
    for part in parts:
        if part.geom_type != 'Polygon':
            continue
        oriented = orient(part, sign=1.0)
        for ring in (oriented.exterior, *oriented.interiors):
            rings.append([[round(float(x), 5), round(float(y), 5)] for x, y in ring.coords])
    return rings


def _silk_paths(path):
    # Gerber lettering often contains arcs; flatten only for visual inspection.
    gerber = GerberFile.open(path)
    lines = []
    for obj in gerber.objects:
        for primitive in obj.to_primitives():
            if type(primitive).__name__ == 'Arc':
                start = math.atan2(primitive.y1 - primitive.cy, primitive.x1 - primitive.cx)
                end = math.atan2(primitive.y2 - primitive.cy, primitive.x2 - primitive.cx)
                sweep = (start - end) % (2 * math.pi) if primitive.clockwise else (end - start) % (2 * math.pi)
                if primitive.is_circle: sweep = 2 * math.pi
                radius = math.hypot(primitive.x1 - primitive.cx, primitive.y1 - primitive.cy)
                steps = max(8, math.ceil(sweep * max(radius, .1) / .08))
                lines.append([[round(primitive.cx + radius * math.cos(start + (-1 if primitive.clockwise else 1) * sweep * i / steps), 5),
                               round(primitive.cy + radius * math.sin(start + (-1 if primitive.clockwise else 1) * sweep * i / steps), 5)]
                              for i in range(steps + 1)])
            else:
                try:
                    from pcb_cam_mask import primitive_geometry
                    lines.extend([[[round(float(x), 5), round(float(y), 5)] for x, y in ring]
                                  for ring in boundary_lines(primitive_geometry(primitive))])
                except ValueError:
                    continue
    return lines


def _exposed_polygons(outline, openings, bounds):
    # The generated raster in mask_image inverts white Gerber openings:
    # white pixels expose/cure the board field; openings remain black.
    board = copper_geometry(GerberFile.open(outline))
    board = board.intersection(Polygon([(bounds[0][0], bounds[0][1]),
                                        (bounds[1][0], bounds[0][1]),
                                        (bounds[1][0], bounds[1][1]),
                                        (bounds[0][0], bounds[1][1])]))
    exposed = board.difference(copper_geometry(GerberFile.open(openings)))
    def polygon_data(geom):
        if geom.geom_type == 'Polygon':
            return [[[[round(float(x), 5), round(float(y), 5)] for x, y in ring]
                     for ring in [geom.exterior.coords, *(interior.coords for interior in geom.interiors)]]]
        return [item for part in getattr(geom, 'geoms', []) for item in polygon_data(part)]
    return polygon_data(exposed)
def _nc_paths(folder, origin, jobs=None, cut_tools=None):
    paths = {'rapid': [], 'cut': [], 'cleared_travel': [], 'isolation': [], 'outline_cut': []}
    transitions, holes = [], []
    for file in (sorted(folder.glob('*.nc')) if jobs is None else [folder / name for name in jobs]):
        if not file.is_file():
            raise ValueError(f'{file.name}: declared NC job missing')
        # Bottom isolation is a separate, manually flipped machine job. Its
        # coordinates must never be represented as top-side cutting geometry.
        if file.name in ('manual_flip_checkpoint_REVIEW.nc', 'manual_toolchange_checkpoint_REVIEW.nc') or (jobs is None and file.name == 'bottom_isolation_REVIEW.nc'):
            continue
        drill = file.stem.lower().startswith('drill_')
        diameter = None
        if drill:
            match = re.fullmatch(r'drill_(\d+(?:\.\d+)?)mm', file.stem, re.I)
            if not match or float(match[1]) <= 0:
                raise ValueError(f'{file.name}: drill diameter missing')
            diameter = float(match[1])
        elif file.stem not in ('top_isolation_REVIEW', 'board_outline_REVIEW', 'bottom_isolation_REVIEW') and not re.fullmatch(r'top_isolation_(rough|fine)_REVIEW', file.stem):
            raise ValueError(f'{file.name}: unknown NC operation')
        xy, z, motion, current = None, None, None, None
        units = absolute = False
        for number, raw in enumerate(file.read_text(encoding='ascii').splitlines(), 1):
            cleared_travel = '(CLEARED TRAVEL)' in raw.upper()
            line = re.sub(r'\([^()]*\)', '', raw).split(';')[0].upper().strip()
            if '(' in line or ')' in line:
                raise ValueError(f'{file.name}:{number}: malformed comment')
            tokens = re.findall(r'[A-Z][+-]?(?:\d+(?:\.\d*)?|\.\d+)', line)
            if re.sub(r'\s+', '', line) != ''.join(tokens):
                raise ValueError(f'{file.name}:{number}: unsupported NC syntax {line}')
            if tokens and tokens[0] == 'G4':
                if (len(tokens) != 2 or tokens[1][0] != 'P' or
                        not 0 < float(tokens[1][1:]) <= 15 or
                        not math.isfinite(float(tokens[1][1:]))):
                    raise ValueError(f'{file.name}:{number}: invalid spindle dwell')
                continue  # Timed pause has no geometric motion.
            words = {}
            for token in tokens:
                letter, value = token[0], float(token[1:])
                if letter not in 'GMXYZFS' or not math.isfinite(value):
                    raise ValueError(f'{file.name}:{number}: unsupported word {token}')
                if letter not in 'GM' and letter in words:
                    raise ValueError(f'{file.name}:{number}: duplicate {letter}')
                words[letter] = value
                if letter == 'G':
                    if value in (0, 1): motion = int(value)
                    elif value == 21: units = True
                    elif value == 90: absolute = True
                    elif value not in (94, 17): raise ValueError(f'{file.name}:{number}: unsupported G{value:g}')
                elif letter == 'M' and value not in (2, 3, 5):
                    raise ValueError(f'{file.name}:{number}: unsupported M{value:g}')
            if not tokens: continue
            if not units or not absolute:
                if any(k in words for k in 'XYZ'): raise ValueError(f'{file.name}:{number}: G21 G90 required before motion')
                continue
            before = xy
            if 'X' in words or 'Y' in words:
                if motion is None or ('Z' in words): raise ValueError(f'{file.name}:{number}: ambiguous XY motion')
                x = words.get('X', xy[0] - origin[0] if xy else None)
                y = words.get('Y', xy[1] - origin[1] if xy else None)
                if x is None or y is None: raise ValueError(f'{file.name}:{number}: incomplete initial XY')
                xy = [round(x + origin[0], 5), round(y + origin[1], 5)]
                if before != xy:
                    if motion == 1 and (z is None or z >= 0):
                        raise ValueError(f'{file.name}:{number}: XY feed without cutting depth')
                    if drill and motion == 1: raise ValueError(f'{file.name}:{number}: lateral drill feed')
                    if before is not None:
                        if cleared_travel and (motion != 1 or not file.stem.endswith('_fine_REVIEW')):
                            raise ValueError(f'{file.name}:{number}: invalid cleared travel')
                        kind = 'rapid' if motion == 0 else 'cleared_travel' if cleared_travel else 'cut'
                        segment = [before, xy]
                        paths[kind].append(segment)
                        if kind == 'cut' and cut_tools is not None:
                            cut_tools.append(jobs[file.name] if jobs is not None else None)
                        if kind == 'cut':
                            paths['outline_cut' if file.stem == 'board_outline_REVIEW' else 'isolation'].append(segment)
            if 'Z' in words:
                if motion is None or xy is None and words['Z'] < 0:
                    raise ValueError(f'{file.name}:{number}: plunge without XY position')
                previous = z
                z = words['Z']
                if previous != z and xy is not None:
                    transitions.append({'xy': xy.copy(), 'from_z_mm': previous, 'to_z_mm': z, 'motion': 'rapid' if motion == 0 else 'cut'})
                    if drill and z < 0:
                        if motion != 1 or previous is None or previous <= 0:
                            raise ValueError(f'{file.name}:{number}: invalid drill plunge')
                        holes.append({'xy': xy.copy(), 'diameter_mm': diameter, 'depth_mm': z})
            if 'M' in words and words['M'] == 2: motion = None
    return paths, transitions, holes


def segment_clearance(paths, copper, diameter, tolerance=0, requested=0):
    """Signed free margin in mm from swept cutter plus requested clearance to copper.

    Index copper polygon boundaries, but use the copper solid to flag an accidental
    path through copper (boundary distance alone would misclassify its interior).
    """
    if not diameter or copper.is_empty:
        return None
    boundaries = [LineString(ring) for ring in boundary_lines(copper) if len(ring) > 1]
    if not boundaries:
        return None
    tree = STRtree(boundaries)
    allowance = (diameter + tolerance) / 2 + requested
    margins = []
    for path in paths:
        line = LineString(path)
        nearest = tree.nearest(line)
        distance = line.distance(boundaries[int(nearest)]) if nearest is not None else None
        if distance is None:
            margins.append(None)
        else:
            margins.append(round((-distance if copper.intersects(line) and not copper.touches(line) else distance) - allowance, 5))
    return margins

def explicit_copper_obstacles(file):
    """Gerber aperture strokes/flashes, excluding region pours, for preview only.

    Region has no aperture width and cannot reliably distinguish a polygonal
    pad from a pour; intentionally omit it from this optional heatmap.
    """
    from pcb_cam_mask import primitive_geometry
    from shapely.ops import unary_union
    dark, clear = [], []
    for obj in file.objects:
        if type(obj).__name__ not in ('Line', 'Arc', 'Flash'):
            continue
        for primitive in obj.to_primitives():
            (dark if primitive.polarity_dark else clear).append(primitive_geometry(primitive))
    if not dark:
        from shapely.geometry import GeometryCollection
        return GeometryCollection()
    shape = unary_union(dark)
    return shape.difference(unary_union(clear)) if clear else shape


def sampled_cut_clearance(paths, copper, diameter, tolerance=0, requested=0, step=.2, index=None):
    """Subdivide cutter centers; report signed surplus over required cutter-plus-clearance radius.

    Only copper is an obstacle. Midpoint values describe each painted subsegment;
    sampling bounds visual resolution independently of original NC segment length.
    """
    if not diameter or copper.is_empty:
        return paths, None
    boundaries = index[0] if index else [LineString(ring) for ring in boundary_lines(copper) if len(ring) > 1]
    if not boundaries:
        return paths, None
    tree = index[1] if index else STRtree(boundaries)
    output, margins = [], []
    radius = (diameter + tolerance) / 2 + requested
    for path in paths:
        for start, end in zip(path, path[1:]):
            count = max(1, math.ceil(math.dist(start, end) / step))
            for i in range(count):
                a = [round(start[k] + (end[k] - start[k]) * i / count, 5) for k in (0, 1)]
                b = [round(start[k] + (end[k] - start[k]) * (i + 1) / count, 5) for k in (0, 1)]
                center = Point((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)
                nearest = tree.nearest(center)
                distance = center.distance(boundaries[int(nearest)])
                if copper.contains(center):
                    distance = -distance
                output.append([a, b])
                margins.append(round(distance - radius, 5))
    return output, margins


def theoretical_isolation(shapes, bounds, step=.08):
    """Illustrative zero-diameter medial lines between distinct explicit copper islands.

    Deliberately excludes Gerber regions/pours and any NC/tool settings. A
    A bounded Euclidean distance transform labels the nearest sampled boundary
    of each island. Label interfaces approximate the tool-independent medial axis.
    Sampling resolution limits both location and width accuracy.
    """
    import numpy as np
    from scipy.ndimage import distance_transform_edt
    islands = [g for g in shapes if not g.is_empty and g.area > 0]
    if len(islands) < 2:
        return [], []
    xmin, ymin = bounds[0]; xmax, ymax = bounds[1]
    nx = int(math.ceil((xmax-xmin)/step)) + 1
    ny = int(math.ceil((ymax-ymin)/step)) + 1
    if nx * ny > 4_000_000:
        step *= math.sqrt(nx * ny / 4_000_000)
        nx = int(math.ceil((xmax-xmin)/step)) + 1
        ny = int(math.ceil((ymax-ymin)/step)) + 1
    labels = np.zeros((ny, nx), dtype=np.int32)
    for index, island in enumerate(islands, 1):
        for ring in boundary_lines(island):
            for a, b in zip(ring, ring[1:]):
                count = max(1, math.ceil(math.dist(a, b) / (step * .5)))
                for i in range(count + 1):
                    x = round((a[0] + (b[0]-a[0])*i/count - xmin)/step)
                    y = round((a[1] + (b[1]-a[1])*i/count - ymin)/step)
                    if 0 <= x < nx and 0 <= y < ny:
                        labels[y, x] = index
    distances, nearest = distance_transform_edt(labels == 0, return_indices=True)
    owners = labels[tuple(nearest)]
    paths, gaps = [], []
    # Each ownership transition is a medial-axis contour element. The nearest
    # seeded boundary on either side supplies a local physical gap estimate.
    for dy, dx in ((0, 1), (1, 0)):
        rows = ny - dy; cols = nx - dx
        left = owners[:rows, :cols]; right = owners[dy:, dx:]
        valid = (left != right) & (left != 0) & (right != 0)
        valid &= (labels[:rows, :cols] == 0) & (labels[dy:, dx:] == 0)
        yy, xx = np.nonzero(valid)
        for y, x in zip(yy.tolist(), xx.tolist()):
            center_x = xmin + (x + dx/2) * step
            center_y = ymin + (y + dy/2) * step
            a = [round(center_x - (dy * step/2), 5), round(center_y + (dx * step/2), 5)]
            b = [round(center_x + (dy * step/2), 5), round(center_y - (dx * step/2), 5)]
            paths.append([a, b])
            first = islands[int(left[y, x])-1]
            second = islands[int(right[y, x])-1]
            point = Point(center_x, center_y)
            gaps.append(round(point.distance(first) + point.distance(second), 5))
    return paths, gaps


def theoretical_cam_isolation(copper, bounds, step=.12):
    """Zero-offset CAM copper contours with local opposing-island gap estimates."""
    if copper.is_empty:
        return [], []
    islands = list(copper.geoms) if hasattr(copper, 'geoms') else [copper]
    boundaries = [island.boundary for island in islands]
    tree = STRtree(boundaries)
    paths, widths = [], []
    for island_index, island in enumerate(islands):
        for ring in boundary_lines(island):
            if len(ring) < 2:
                continue
            path, gaps = [], []
            for start, end in zip(ring, ring[1:]):
                count = max(1, math.ceil(math.dist(start, end) / step))
                for i in range(count):
                    a = [round(start[k] + (end[k]-start[k])*i/count, 5) for k in (0, 1)]
                    b = [round(start[k] + (end[k]-start[k])*(i+1)/count, 5) for k in (0, 1)]
                    if not path:
                        path.append(a)
                    path.append(b)
                    midpoint = Point((a[0]+b[0])/2, (a[1]+b[1])/2)
                    radius = step
                    other = []
                    while not other and radius < 10000 and len(boundaries) > 1:
                        other = [int(j) for j in tree.query(midpoint.buffer(radius)) if int(j) != island_index]
                        radius *= 2
                    gap = min((midpoint.distance(boundaries[j]) for j in other), default=0.)
                    gaps.append(round(gap, 5))
            if gaps:
                paths.append(path)
                widths.append(gaps)
    return paths, widths

def explicit_copper_islands(file):
    """Distinct aperture primitives; merge touching copper, never include pours."""
    from pcb_cam_mask import primitive_geometry
    shapes = []
    for obj in file.objects:
        if type(obj).__name__ not in ('Line', 'Arc', 'Flash') or not obj.polarity_dark:
            continue
        shapes.extend(primitive_geometry(p) for p in obj.to_primitives() if p.polarity_dark)
    merged = unary_union(shapes) if shapes else Polygon()
    return list(merged.geoms) if hasattr(merged, 'geoms') else [merged]


def export_preview(source, destination):
    source, destination = Path(source), Path(destination)
    generated = (source / 'manifest.json').exists()
    if generated:
        manifest = json.loads((source / 'manifest.json').read_text(encoding='utf-8'))
        folder = source / 'input'
        if not folder.exists():
            original = Path(manifest['input'])
            if original.is_file():
                folder.mkdir()
                with zipfile.ZipFile(original) as archive:
                    for item in archive.infolist():
                        member = Path(item.filename)
                        if member.is_absolute() or '..' in member.parts or item.file_size > 30_000_000:
                            raise ValueError('Unsafe source ZIP member')
                    archive.extractall(folder)
            else:
                folder = original
        names = manifest['files']
        def locate(name):
            matches = list(folder.rglob(name))
            if len(matches) != 1: raise ValueError(f'{name}: expected exactly one source, found {len(matches)}')
            return matches[0]
        copper, mask, outline = (locate(names[key]) for key in ('copper', 'mask', 'outline'))
        bounds = manifest['outline_bbox_mm']
    else:
        def unique(ext):
            matches = list(source.rglob('*' + ext))
            if len(matches) != 1: raise ValueError(f'{ext}: expected one file, found {len(matches)}')
            return matches[0]
        copper, mask, outline = (unique(ext) for ext in ('.GTL', '.GTS', '.GKO'))
        geometry = copper_geometry(GerberFile.open(outline))
        xmin, ymin, xmax, ymax = geometry.bounds
        bounds = [[xmin, ymin], [xmax, ymax]]
    # Back artwork is in the flipped-board view; the generated back NC already
    # carries this X reflection and must not be reflected a second time.
    if not generated:
        folder = source
    back_sources = {}
    for kind, key, ext in (('copper', 'bottom_copper', '.GBL'), ('uv', 'bottom_mask', '.GBS'), ('silk', 'bottom_silk', '.GBO')):
        if generated and names.get(key):
            back_sources[kind] = locate(names[key])
        else:
            matches = list(folder.rglob('*' + ext))
            if len(matches) > 1:
                raise ValueError(f'{ext}: expected at most one source, found {len(matches)}')
            back_sources[kind] = matches[0] if matches else None
    reflect = lambda paths: [[[round(bounds[0][0] + bounds[1][0] - x, 5), y] for x, y in path] for path in paths]
    layers = {'copper': _rings(copper), 'outline': _rings(outline), 'uv': [], 'silk': [], 'drill': [], 'isolation': [], 'outline_cut': [], 'rapid': [], 'cut': [], 'z': [],
              'back_copper': reflect(_rings(back_sources['copper'])) if back_sources['copper'] else [],
              'back_uv': reflect(_rings(back_sources['uv'])) if back_sources['uv'] else [],
              'back_silk': reflect(_silk_paths(back_sources['silk'])) if back_sources['silk'] else [],
              'back_isolation': [], 'back_cut': [], 'back_rapid': [], 'back_z': [], 'back_drill': [], 'back_outline': []}
    # Reference contours use complete CAM copper; cutter selection only changes reachability color.
    complete_copper = copper_geometry(GerberFile.open(copper))
    theoretical, gap_widths = theoretical_cam_isolation(complete_copper, bounds)
    layers['theoretical_isolation'] = theoretical
    # Source GTS dark geometry denotes mask openings, not the cured field.
    layers['uv'] = _rings(mask)
    silk_files = list(folder.rglob('*.GTO')) if generated else list(source.rglob('*.GTO'))
    if len(silk_files) == 1:
        layers['silk'] = _silk_paths(silk_files[0])
    exposed = _exposed_polygons(outline, mask, bounds)
    z_transitions, drill_holes = [], []
    if generated:
        from uv_preview_export import exposure_polygons
        if (source / 'mask_settings.json').exists():
            exposed = exposure_polygons(source, bounds)
        staged = (manifest.get('multi_tool') or {}).get('stages') or []
        jobs = {}
        for stage in staged:
            name = stage['nc_file']
            if name not in ('top_isolation_rough_REVIEW.nc', 'top_isolation_fine_REVIEW.nc') or name in jobs:
                raise ValueError(f'{name}: invalid or duplicate staged job')
            jobs[name] = {'tool_id': stage['tool_id'],
                          'tool_display_name': stage.get('tool_display_name', stage['tool_id'].title()),
                          'tool_diameter_mm': stage['tool_diameter_mm'],
                          'stage': stage['tool_id'], 'nc_file': name}
            if 'inventory_tool_id' in stage:
                jobs[name]['tool_id'] = stage['inventory_tool_id']
        legacy = {'tool_id': 'isolation', 'tool_display_name': 'Isolation',
                  'tool_diameter_mm': manifest.get('isolation_tool_dia_mm'),
                  'stage': 'single', 'nc_file': 'top_isolation_REVIEW.nc'}
        if staged and (source / 'top_isolation_REVIEW.nc').exists():
            raise ValueError('staged and legacy top isolation jobs coexist')
        for name in ('top_isolation_REVIEW.nc', 'board_outline_REVIEW.nc'):
            if (source / name).exists():
                jobs[name] = legacy if name.startswith('top_') else None
        for file in sorted(source.glob('drill_*.nc')):
            jobs[file.name] = None
        cut_tools = []
        paths, z_transitions, drill_holes = _nc_paths(source, manifest['cnc_origin_mm'], jobs, cut_tools)
        back_nc = source / 'bottom_isolation_REVIEW.nc'
        back_cut_tools = []
        if back_nc.exists():
            if not back_sources['copper']:
                raise ValueError('bottom isolation NC has no bottom copper source')
            back_tool = {'tool_id': 'back_isolation', 'tool_display_name': 'Back isolation',
                         'tool_diameter_mm': manifest.get('isolation_tool_dia_mm'),
                         'stage': 'single', 'nc_file': back_nc.name}
            back_paths, back_transitions, _ = _nc_paths(source, manifest['cnc_origin_mm'],
                                                         {back_nc.name: back_tool}, back_cut_tools)
            layers['back_rapid'] = back_paths['rapid']
            layers['back_cut'] = back_paths['cut']
            layers['back_isolation'] = back_paths['isolation']
            layers['back_z'] = [[item['xy']] for item in back_transitions]
        layers.update(paths)
        layers['drill'] = [[hole['xy']] for hole in drill_holes]
        layers['z'] = [[transition['xy']] for transition in z_transitions]
    diameter = manifest.get('isolation_tool_dia_mm') if generated else None
    margins = None
    if generated and layers['isolation']:
        # Preserve original NC ordering in cut while excluding outline from the
        # copper isolation heatmap (outline has no isolation cutter semantics).
        copper_shape = explicit_copper_obstacles(GerberFile.open(copper))
        original = layers['cut']
        isolation_ids = {id(path) for path in layers['isolation']}
        boundaries = [LineString(ring) for ring in boundary_lines(copper_shape) if len(ring) > 1]
        index = (boundaries, STRtree(boundaries)) if boundaries else None
        cut, margins = [], []
        isolation, outline_cut, sampled_tools = [], [], []
        for path, tool in zip(original, cut_tools):
            if id(path) in isolation_ids:
                pieces, values = sampled_cut_clearance([path], copper_shape, tool['tool_diameter_mm'] if tool else diameter,
                    manifest.get('isolation_tool_dia_tolerance_mm', 0),
                    requested=manifest.get('isolation_copper_clearance_mm', 0), index=index)
                cut.extend(pieces); margins.extend(values if values is not None else [None] * len(pieces))
                isolation.extend(pieces); sampled_tools.extend([tool] * len(pieces))
            else:
                cut.append(path); margins.append(None); outline_cut.append(path); sampled_tools.append(tool)
        layers['cut'], layers['isolation'], layers['outline_cut'] = cut, isolation, outline_cut
        cut_tools = sampled_tools
    groups = []
    if generated:
        for side, segments, tools in (('front', layers['cut'], cut_tools),
                                       ('back', layers['back_cut'], back_cut_tools)):
            for segment, tool in zip(segments, tools):
                if tool is None:
                    continue  # Outline and drills have no declared isolation cutter.
                group = next((item for item in groups if item['id'] == tool['tool_id']
                              and item['side'] == side), None)
                if group is None:
                    group = {'id': tool['tool_id'], 'name': tool['tool_display_name'],
                             'diameter_mm': tool['tool_diameter_mm'], 'side': side, 'paths': []}
                    groups.append(group)
                group['paths'].append(segment)
    result = {'version': 2, 'units': 'mm', 'coordinate_system': 'board_y_up',
              'bounds_mm': bounds, 'layers': layers, 'theoretical_gap_width_mm': gap_widths,
              'layer_sides': {name: 'back' if name.startswith('back_') else 'front' for name in layers},
              'back_source_status': {kind: 'present' if path else 'absent' for kind, path in back_sources.items()},
              'back_coordinate_transform': 'mirror_design_x_about_outline_center; NC_already_flipped',
              'theoretical_meaning': 'complete_CAM_copper_boundary_contours_not_NC',
              'cut_clearance_margin_mm': margins, 'z_transitions': z_transitions,
              'drill_holes': drill_holes, 'uv_exposed': exposed,
              'omitted_regions': (manifest.get('multi_tool') or {}).get('omitted_residuals', []) if generated else [],
              'large_area_review': manifest.get('large_area_review') if generated else None,
              # Indices align exactly with layers.cut/back_cut after clearance subdivision.
              'cut_tools': cut_tools if generated else [],
              'cut_tool_groups': groups,
              'back_cut_tools': back_cut_tools if generated else [],
              'isolation_tool_dia_mm': manifest.get('isolation_tool_dia_mm') if generated else None,
              'isolation_tool_dia_tolerance_mm': manifest.get('isolation_tool_dia_tolerance_mm', 0) if generated else 0,
              'isolation_copper_clearance_mm': manifest.get('isolation_copper_clearance_mm', 0) if generated else 0,
              'exposure_polarity': 'white_exposed_board_minus_mask_openings',
              'preview_stage': 'generated' if generated else 'source',
              'uv_meaning': 'source_solder_mask_openings_not_cured_field',
              'nc_meaning': 'XY_projection_review_only_no_Z_or_collision_simulation'}
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(json.dumps(result, separators=(',', ':')), encoding='utf-8')
    return result


if __name__ == '__main__':
    import sys
    export_preview(sys.argv[1], sys.argv[2])
