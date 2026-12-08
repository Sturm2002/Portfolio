"""Board-aligned inspection overlays from generated job and Gerber sources."""
import io
import json
import re
from pathlib import Path
from PIL import Image
from gerbonara import GerberFile
import resvg_py


def render_gerber(path, bounds, pixels_per_mm=12):
    (xmin,ymin),(xmax,ymax)=bounds
    w=max(1,round((xmax-xmin)*pixels_per_mm));h=max(1,round((ymax-ymin)*pixels_per_mm))
    svg=str(GerberFile.open(path).to_svg(force_bounds=bounds,fg='white',bg='black'))
    svg=re.sub(r'(<svg\b[^>]*?)\bwidth="[^"]+"',rf'\g<1>width="{w}px"',svg,count=1)
    svg=re.sub(r'(<svg\b[^>]*?)\bheight="[^"]+"',rf'\g<1>height="{h}px"',svg,count=1)
    return Image.open(io.BytesIO(resvg_py.svg_to_bytes(svg_string=svg))).convert('L')


def load_overlays(out):
    out=Path(out)
    manifest=json.loads((out/'manifest.json').read_text(encoding='utf-8'))
    bounds=manifest['outline_bbox_mm']
    files=manifest['files'];source=out/'input'
    def find(name):
        hits=list(source.rglob(name))
        if len(hits)!=1:raise ValueError(f'Layer {name}: {len(hits)} matches')
        return hits[0]
    copper=render_gerber(find(files['copper']),bounds)
    pads=render_gerber(find(files['mask']),bounds)
    outline=render_gerber(find(files['outline']),bounds)
    silk=None
    silks=[p for p in source.rglob('*') if p.is_file() and p.suffix.lower()=='.gto']
    if len(silks)==1:silk=render_gerber(silks[0],bounds)
    # Source GTS is vector solder-mask artwork. White denotes openings;
    # the UV-cured field is the complement. Do not display raster PWMA input.
    svg=str(GerberFile.open(find(files['mask'])).to_svg(force_bounds=bounds,fg='white',bg='black'))
    vector={'svg':svg,'bounds_mm':bounds,'coordinate_system':'gerber_mm_y_up',
            'canvas_transform':'translate(-xmin, ymax) then scale(1, -1)',
            'polarity':'white_openings_black_cured_field',
            'note':'SVG represents source openings; UV curing is their complement. Printer flips are not applied.'}
    return {'bounds':bounds,'origin':tuple(manifest['cnc_origin_mm']), 'source_out':out,
            'images':{'copper':copper,'pads':pads,'outline':outline,'silk':silk,'mask':None},
            'mask_vector':vector,'jobs':sorted(out.glob('*.nc')),
            'tool_dia':manifest['isolation_tool_dia_mm']}
