"""Conservative read-only discovery of enclosed, tool-fit copper-free pockets.

Candidates are not confirmed targets and never enable machining.
"""
import math
import argparse
import json
import os
import tempfile
from pathlib import Path
from shapely import wkb
from shapely.geometry import Polygon
from shapely.ops import unary_union


def _parts(geometry):
    if geometry.is_empty:
        return []
    if geometry.geom_type == 'Polygon':
        return [geometry]
    return [p for g in geometry.geoms for p in _parts(g)]


def discover_from_gerbers(source, tool_diameter_mm, *, min_area_mm2=10):
    """Read source artwork as composite copper; never interpret blank board as intent."""
    from pathlib import Path
    from tempfile import TemporaryDirectory
    from gerbonara import GerberFile
    from pcb_cam_mask import source_files, select, outline_contour, copper_geometry
    with TemporaryDirectory() as scratch:
        files = source_files(Path(source), Path(scratch))
        board = Polygon(outline_contour(GerberFile.open(select(files, '.gko'))))
        top = copper_geometry(GerberFile.open(select(files, '.gtl')))
        bottom_file = select(files, '.gbl', required=False)
        bottom = copper_geometry(GerberFile.open(bottom_file)) if bottom_file else None
        return discover_candidates(board, top, bottom, tool_diameter_mm,
                                   min_area_mm2=min_area_mm2)


def discover_candidates(board, copper_top, copper_bottom, tool_diameter_mm, *, min_area_mm2=10):
    if (not board.is_valid or board.is_empty or not math.isfinite(tool_diameter_mm)
            or tool_diameter_mm <= 0 or not math.isfinite(min_area_mm2) or min_area_mm2 <= 0):
        raise ValueError('Invalid discovery geometry or thresholds')
    result = {'candidates': [], 'omissions': [], 'confirmed_targets': [], 'machine_ready': False}
    for side, copper in (('top', copper_top), ('bottom', copper_bottom)):
        if copper is None:
            continue
        if not copper.is_valid:
            raise ValueError('Invalid composite copper')
        # Only bounded holes of copper are candidates. Exterior board voids and
        # gaps open to the board edge cannot imply an operator's removal intent.
        for area in _parts(copper.intersection(board)):
            for ring in area.interiors:
                pocket = Polygon(ring)
                radius = tool_diameter_mm / 2
                # Keep the proposed target inside a reachable cutter sweep, with
                # clearance from copper; the raw hole boundary is not cuttable.
                candidate = pocket.buffer(-radius - .01).buffer(radius).intersection(pocket.buffer(-.01))
                reason = ('below_min_area' if pocket.area < min_area_mm2 else
                          'no_tool_fit' if candidate.is_empty else None)
                item = {'side': side, 'polygon_wkb_hex': wkb.dumps(candidate if not candidate.is_empty else pocket).hex(),
                        'area_mm2': candidate.area if not candidate.is_empty else pocket.area}
                if reason:
                    result['omissions'].append({**item, 'reason': reason})
                else:
                    result['candidates'].append({**item, 'status': 'review_only'})
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('input')
    parser.add_argument('output')
    parser.add_argument('--tool-dia', type=float, required=True)
    parser.add_argument('--min-area-mm2', type=float, required=True)
    args = parser.parse_args()
    result = discover_from_gerbers(args.input, args.tool_dia, min_area_mm2=args.min_area_mm2)
    destination = Path(args.output)
    with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=destination.parent,
                                     prefix='.pocket-candidates-', suffix='.json', delete=False) as stream:
        temporary = Path(stream.name)
        try:
            json.dump(result, stream, indent=2)
        except BaseException:
            temporary.unlink(missing_ok=True)
            raise
    os.replace(temporary, destination)


if __name__ == '__main__':
    main()
