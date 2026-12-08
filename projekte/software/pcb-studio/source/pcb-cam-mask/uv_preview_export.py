"""Board-aligned exposure geometry from the actual generated printer raster.

The PNG is the input to PWMA conversion; quantization can change grayscale but
not the thresholded exposure except near antialiased edges. Never interpret the
source Gerber as the printed layer here.
"""
import json
from pathlib import Path
from PIL import Image


def exposure_polygons(output, bounds, threshold=128, max_rectangles=250000):
    output = Path(output)
    settings = json.loads((output / 'mask_settings.json').read_text(encoding='utf-8'))
    pitch = settings['assumed_pixel_pitch_mm']
    ox, oy = settings['pixels_offset']
    xmin, ymin = bounds[0]
    xmax, ymax = bounds[1]
    w, h = (round((xmax - xmin) / pitch), round((ymax - ymin) / pitch))
    clearance = settings.get('uv_pad_clearance_mm', 0)
    radius = __import__('math').ceil(clearance / pitch) if clearance else 0
    with Image.open(output / 'mask_top_mono4k_PREVIEW.png') as image:
        image = image.convert('L')
        # Invert printer flips in the inspection view, including the padded
        # clearance pixels: mask_image flips the expanded image before pasting.
        left, top = ox - radius, oy - radius
        rw, rh = w + 2 * radius, h + 2 * radius
        if left < 0 or top < 0 or left + rw > image.width or top + rh > image.height:
            raise ValueError('Mask raster extends outside LCD')
        active = {}
        rectangles = []
        pixels = image.load()
        for row in range(h):
            runs = []
            start = None
            for col in range(w + 1):
                lit = False
                if col < w:
                    sx, sy = col + radius, row + radius
                    if settings.get('flip_x'): sx = rw - 1 - sx
                    if settings.get('flip_y'): sy = rh - 1 - sy
                    lit = pixels[left + sx, top + sy] >= threshold
                if lit and start is None:
                    start = col
                elif not lit and start is not None:
                    runs.append((start, col))
                    start = None
            following = {}
            for run in runs:
                first = active.pop(run, row)
                following[run] = first
            for (a, b), first in active.items():
                rectangles.append((a, first, b, row))
            active = following
            if len(rectangles) + len(active) > max_rectangles:
                raise ValueError('Exposure contour complexity exceeds safe preview limit')
        for (a, b), first in active.items():
            rectangles.append((a, first, b, h))
    def point(x, y):
        return [round(xmin + x * pitch, 6), round(ymax - y * pitch, 6)]
    return [[[point(a, t), point(b, t), point(b, d), point(a, d)]]
            for a, t, b, d in rectangles]
