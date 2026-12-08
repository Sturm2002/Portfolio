"""Explicit large-area removal targets: conservative, read-only geometry review.

Input JSON: {"targets": [{"side": "top|bottom", "polygon_mm": [[x,y],...]}]}.
Coordinates use unflipped Gerber millimetres; final point repeats first. Bottom
polygons are reflected in X about the board bounding box for physical Y-axis flip.
No polygon is inferred from Gerber polarity. This module never emits machine code.
"""
import argparse
import json
import math
from pathlib import Path

from gerbonara import GerberFile
from shapely.affinity import affine_transform
from shapely.geometry import Polygon

from pcb_cam_mask import copper_geometry, outline_contour


def validate_pocket_settings(explicit_polygon_only, targets_path, overlap_percent, max_depth_mm):
    """Fail closed: pocket controls are not yet a qualified NC operation."""
    if (type(overlap_percent) not in (int, float) or not math.isfinite(overlap_percent)
            or not 10 <= overlap_percent <= 80 or type(max_depth_mm) not in (int, float)
            or not math.isfinite(max_depth_mm) or not .01 <= max_depth_mm <= .5):
        raise ValueError('Pocket overlap or maximum depth outside conservative bounds')
    if explicit_polygon_only and not targets_path:
        raise ValueError('Pocket requires explicit side-tagged target polygons')
    if explicit_polygon_only not in (True, False):
        raise ValueError('Pocket explicit polygon switch must be boolean')
    return explicit_polygon_only


def review_targets(targets, board, copper_top, tool_diameter_mm, *, copper_bottom=None,
                   clearance_mm=0, keepout=None, swept=None):
    if not math.isfinite(tool_diameter_mm) or tool_diameter_mm <= 0 or not math.isfinite(clearance_mm) or clearance_mm < 0:
        raise ValueError('Invalid cutter diameter or clearance')
    if not board.is_valid or board.is_empty:
        raise ValueError('Invalid board')
    radius = tool_diameter_mm / 2 + clearance_mm
    result = []
    for target in targets:
        if set(target) != {'side', 'polygon_mm'} or target['side'] not in ('top', 'bottom'):
            raise ValueError('Target requires side and polygon_mm only')
        points = target['polygon_mm']
        if (not isinstance(points, list) or len(points) < 4 or points[0] != points[-1]
                or any(not isinstance(p, list) or len(p) != 2 or any(type(v) not in (int, float) or not math.isfinite(v) for v in p) for p in points)):
            raise ValueError('Target must be a finite, explicitly closed polygon')
        poly = Polygon(points)
        if not poly.is_valid or poly.is_empty or poly.area <= 0 or not board.covers(poly):
            raise ValueError('Invalid or out-of-board target polygon')
        side = target['side']
        source_copper = copper_top if side == 'top' else copper_bottom
        if source_copper is None:
            raise ValueError('Bottom target requires bottom copper geometry')
        mirror = lambda g: affine_transform(g, [-1, 0, 0, 1, board.bounds[0] + board.bounds[2], 0])
        physical = mirror(poly) if side == 'bottom' else poly
        physical_copper = mirror(source_copper) if side == 'bottom' else source_copper
        candidate = physical.buffer(-radius)
        # A valid center region alone is not proof of cutter entry or complete coverage.
        status = ('rejected_copper' if poly.intersects(source_copper.buffer(clearance_mm)) else
                  'rejected_keepout' if keepout is not None and physical.buffer(radius).intersects(keepout) else
                  'rejected_no_tool_fit' if candidate.is_empty else 'review_only')
        if status == 'review_only' and candidate.buffer(radius).intersects(physical_copper):
            status = 'rejected_copper'
        existing = swept if swept is not None else Polygon()
        result.append(dict(side=side, status=status, machine_ready=False,
                           polygon_area_mm2=poly.area, machine_polygon_bounds_mm=list(physical.bounds),
                           candidate_area_mm2=candidate.area if status == 'review_only' else 0,
                           missing_coverage_mm2=physical.difference(existing).area,
                           reason='Entry, full cutter sweep and fixture clearance are unproven; no NC generated'))
    return result


def attach_job_review(targets_path, source, manifest, preview):
    """Attach explicit, non-executable target diagnostics to a generated job."""
    if not targets_path:
        return None
    data = json.loads(Path(targets_path).read_text(encoding='utf-8'))
    if set(data) != {'targets'} or not isinstance(data['targets'], list):
        raise ValueError('Expected targets array only')
    source = Path(source)
    names = manifest['files']
    def locate(name):
        matches = list(source.rglob(name))
        if len(matches) != 1:
            raise ValueError(f'{name}: expected exactly one input file')
        return matches[0]
    board = Polygon(outline_contour(GerberFile.open(locate(names['outline']))))
    top = copper_geometry(GerberFile.open(locate(names['copper'])))
    bottom_name = names.get('bottom_copper')
    bottom = copper_geometry(GerberFile.open(locate(bottom_name))) if bottom_name else None
    items = review_targets(data['targets'], board, top, manifest['isolation_tool_dia_mm'],
                           copper_bottom=bottom, clearance_mm=manifest.get('isolation_copper_clearance_mm', 0))
    for item, target in zip(items, data['targets']):
        item['requested_outline_mm'] = target['polygon_mm']
        item['achievable_area_mm2'] = 0  # No entry or sweep has been qualified.
        item['remaining_area_mm2'] = item['missing_coverage_mm2']
    result = {'operation': 'large_area_review_only', 'machine_ready': False,
              'fixture_known': False, 'targets': items}
    manifest['large_area_review'] = result
    preview['large_area_review'] = result
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('targets_json', help='Explicit target JSON, never inferred from Gerber')
    parser.add_argument('top_gerber')
    parser.add_argument('outline_gerber')
    parser.add_argument('--bottom-gerber')
    parser.add_argument('--tool-diameter-mm', type=float, required=True)
    parser.add_argument('--clearance-mm', type=float, default=0)
    parser.add_argument('--keepout-json', help='JSON {"polygons_mm": [closed polygon,...]} in physical machine coordinates')
    args = parser.parse_args()
    data = json.loads(Path(args.targets_json).read_text(encoding='utf-8'))
    if set(data) != {'targets'} or not isinstance(data['targets'], list):
        parser.error('Expected JSON object with targets array only')
    board = Polygon(outline_contour(GerberFile.open(args.outline_gerber)))
    top = copper_geometry(GerberFile.open(args.top_gerber))
    bottom = copper_geometry(GerberFile.open(args.bottom_gerber)) if args.bottom_gerber else None
    keepout = None
    if args.keepout_json:
        from shapely.ops import unary_union
        fixture = json.loads(Path(args.keepout_json).read_text(encoding='utf-8'))
        if set(fixture) != {'polygons_mm'} or not isinstance(fixture['polygons_mm'], list):
            parser.error('Expected polygons_mm array')
        polygons = [Polygon(p) for p in fixture['polygons_mm']]
        if any(not p.is_valid or p.is_empty for p in polygons):
            parser.error('Invalid fixture keepout')
        keepout = unary_union(polygons)
    print(json.dumps({'operation': 'large_area_review_only', 'machine_ready': False,
                      'fixture_known': args.keepout_json is not None,
                      'targets': review_targets(data['targets'], board, top, args.tool_diameter_mm,
                                                copper_bottom=bottom, clearance_mm=args.clearance_mm,
                                                keepout=keepout)}, indent=2))


if __name__ == '__main__':
    main()
