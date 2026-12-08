"""Pan/zoom inspection canvases. Geometry is visual guidance, not CNC simulation."""
import math
import json
from pathlib import Path
from gerbonara import GerberFile
import tkinter as tk
from PIL import Image, ImageTk
from shapely.affinity import scale
from shapely.ops import unary_union
from pcb_cam_mask import primitive_geometry, boundary_lines


class ImageViewport(tk.Canvas):
    def __init__(self, master, **kwargs):
        super().__init__(master, highlightthickness=0, **kwargs)
        self.image=None;self.zoom=1.;self.ox=0.;self.oy=0.;self._photo=None
        self.bind('<MouseWheel>',self.wheel)
        self.bind('<Button-4>',lambda e:self.zoom_at(e.x,e.y,1.15))
        self.bind('<Button-5>',lambda e:self.zoom_at(e.x,e.y,1/1.15))
        self.bind('<ButtonPress-1>',lambda e:self.scan_mark(e.x,e.y))
        self.bind('<B1-Motion>',self.pan)
        self.bind('<Configure>',lambda e:self.render())
    def set_image(self,image):
        self.image=image.copy();self.fit()
    def fit(self):
        if self.image is None:return
        w=max(self.winfo_width(),400);h=max(self.winfo_height(),300)
        self.zoom=min((w-40)/self.image.width,(h-40)/self.image.height)
        self.ox=(w-self.image.width*self.zoom)/2
        self.oy=(h-self.image.height*self.zoom)/2
        self.render()
    def wheel(self,event):
        self.zoom_at(event.x,event.y,1.15 if event.delta>0 else 1/1.15)
        return 'break'
    def zoom_at(self,x,y,factor):
        if self.image is None:return
        old=self.zoom;self.zoom=max(.03,min(30,self.zoom*factor))
        self.ox=x-(x-self.ox)*self.zoom/old
        self.oy=y-(y-self.oy)*self.zoom/old
        self.render()
    def pan(self,event):
        self.ox+=event.x-self._mark[0];self.oy+=event.y-self._mark[1]
        self._mark=(event.x,event.y);self.render()
    def scan_mark(self,x,y):self._mark=(x,y)
    def render(self):
        self.delete('all')
        if self.image is None:return
        w=max(1,self.winfo_width());h=max(1,self.winfo_height())
        left=max(0,math.floor(-self.ox/self.zoom));top=max(0,math.floor(-self.oy/self.zoom))
        right=min(self.image.width,math.ceil((w-self.ox)/self.zoom));bottom=min(self.image.height,math.ceil((h-self.oy)/self.zoom))
        if right<=left or bottom<=top:return
        target=(max(1,round((right-left)*self.zoom)),max(1,round((bottom-top)*self.zoom)))
        part=self.image.crop((left,top,right,bottom)).resize(target,Image.Resampling.NEAREST if self.zoom>2 else Image.Resampling.BILINEAR)
        self._photo=ImageTk.PhotoImage(part, master=self)
        self.create_image(self.ox+left*self.zoom,self.oy+top*self.zoom,anchor='nw',image=self._photo)
        self.create_text(12,12,anchor='nw',text=f'{self.zoom*100:.0f}% · Scrollen: Zoom · Ziehen: Verschieben',fill='#ffffff')


class PathViewport(tk.Canvas):
    def __init__(self,master,**kwargs):
        super().__init__(master,highlightthickness=0,**kwargs)
        self.points=[];self.diameter=.2;self.zoom=1.;self.pan_x=0.;self.pan_y=0.;self.rapids=True;self.cuts=True
        self.bind('<MouseWheel>',self.wheel)
        self.bind('<ButtonPress-1>',lambda e:self.mark(e.x,e.y))
        self.bind('<B1-Motion>',self.drag)
        self.bind('<Configure>',lambda e:self.render())
    def set_path(self,points,diameter):
        self.points=list(points);self.diameter=max(0.,float(diameter));self.zoom=1.;self.pan_x=self.pan_y=0.;self.render()
    def mark(self,x,y):self._mark=x,y
    def drag(self,e):
        self.pan_x+=e.x-self._mark[0];self.pan_y+=e.y-self._mark[1];self.mark(e.x,e.y);self.render()
    def wheel(self,e):
        old=self.zoom;self.zoom=max(.25,min(80,self.zoom*(1.2 if e.delta>0 else 1/1.2)))
        self.pan_x=e.x-(e.x-self.pan_x)*self.zoom/old
        self.pan_y=e.y-(e.y-self.pan_y)*self.zoom/old
        self.render();return 'break'
    def render(self):
        self.delete('all')
        pts=self.points
        if not pts:
            self.create_text(max(200,self.winfo_width())/2,max(200,self.winfo_height())/2,text='CAM erzeugen oder NC ablegen\nScrollen: Zoom · Ziehen: Verschieben',fill='#b9c7bf',justify='center');return
        xs=[p[0] for p in pts];ys=[p[1] for p in pts];xmin,xmax=min(xs),max(xs);ymin,ymax=min(ys),max(ys)
        w=max(200,self.winfo_width());h=max(200,self.winfo_height());s=min((w-60)/max(.01,xmax-xmin),(h-60)/max(.01,ymax-ymin))*self.zoom
        prev=None;radius=max(.5,self.diameter*s/2)
        is_drill=self.diameter>0 and getattr(self,'drill_mode',False)
        for x,y,cut in pts:
            px=30+(x-xmin)*s+self.pan_x;py=h-30-(y-ymin)*s+self.pan_y
            if is_drill and cut and self.cuts and radius>=2 and -radius<px<w+radius and -radius<py<h+radius:
                self.create_oval(px-radius,py-radius,px+radius,py+radius,fill='#1b5848',outline='#54dbab')
            if prev and ((cut and self.cuts) or (not cut and self.rapids)):
                if cut and not is_drill and radius>=2 and max(px,prev[0])+radius>=0 and min(px,prev[0])-radius<=w and max(py,prev[1])+radius>=0 and min(py,prev[1])-radius<=h:
                    self.create_line(*prev,px,py,fill='#1b5848',width=min(80,radius*2),capstyle='round')
                self.create_line(*prev,px,py,fill='#54dbab' if cut else '#96a4ba',width=1,dash=() if cut else (3,3))
            prev=px,py
        self.create_text(12,12,anchor='nw',text=f'X {xmin:.2f}…{xmax:.2f}  Y {ymin:.2f}…{ymax:.2f} mm  · Werkzeug Ø {self.diameter:.3f} mm (nominal)',fill='white')
        self.create_text(12,32,anchor='nw',text='XY-Projektion · keine Kollisions-/Z-Simulation · Scrollen: Zoom, Ziehen: Pan',fill='#becfc5')


# All raster layers share the outline bounding box and therefore one pixel grid.
LAYER_COLORS = {'copper': (218, 145, 67), 'pads': (255, 211, 108),
                'mask': (69, 174, 225), 'outline': (231, 239, 230),
                'silk': (206, 117, 210)}

def compose_layers(images, visible):
    layers = [image for image in images.values() if image is not None]
    if not layers:
        return None
    size = layers[0].size
    if any(image.size != size for image in layers):
        raise ValueError('Overlay layers must share board pixel dimensions')
    result = Image.new('RGB', size, '#18211f')
    for name, color in LAYER_COLORS.items():
        if name == 'mask':
            continue
        image = images.get(name)
        if image is not None and visible.get(name, False):
            mask = image.convert('L').point(lambda value: 160 if value > 127 else 0)
            result.paste(Image.new('RGB', size, color), (0, 0), mask)
    return result

def board_segments(points, bounds, size):
    (xmin, ymin), (xmax, ymax) = bounds
    if xmax <= xmin or ymax <= ymin:
        raise ValueError('Invalid board outline bounds')
    width, height = size
    def project(point):
        return ((point[0]-xmin)*width/(xmax-xmin),
                height-(point[1]-ymin)*height/(ymax-ymin))
    return [(project(start), project(end)) for start, end in zip(points, points[1:]) if end[2]]

def board_polylines(points, bounds, size):
    """Group consecutive cutting edges without bridging a rapid move."""
    (xmin, ymin), (xmax, ymax) = bounds
    width, height = size
    def project(p):
        return ((p[0]-xmin)*width/(xmax-xmin), height-(p[1]-ymin)*height/(ymax-ymin))
    runs = []
    run = []
    previous = None
    for point in points:
        if previous is not None and point[2]:
            if not run:
                run = [project(previous)]
            run.append(project(point))
        elif run:
            runs.append(run)
            run = []
        previous = point
    if run:
        runs.append(run)
    return runs

class CompositeViewport(ImageViewport):
    def __init__(self, master, **kwargs):
        super().__init__(master, **kwargs)
        self.overlays = None
        self.visible = {name: True for name in LAYER_COLORS}
        self.visible.update(isolation=True, drill=True)
        self.paths = {}
        self.mask_shapes = []
        self._raster_key = None
        self._raster_pending = None

    def set_overlays(self, overlays, paths=None, mask_shapes=None):
        self.overlays = overlays
        self.paths = paths or {}
        self.mask_shapes = mask_shapes or []
        self.refresh(fit=True)

    def set_mask_inspection(self, clearance_mm=0, inspect_flip_x=False, inspect_flip_y=False):
        """Update board inspection contours only; printer flips remain independent."""
        if self.overlays is not None and self.overlays.get('source_out') is not None:
            self.mask_shapes = mask_geometry(self.overlays['source_out'], clearance_mm,
                                             inspect_flip_x, inspect_flip_y,
                                             self.overlays['bounds'])

    def refresh(self, fit=False):
        if self.overlays is None:
            return
        image = compose_layers(self.overlays['images'], self.visible)
        if image is None:
            return
        self.image = image
        self._raster_key = None
        self.delete('vector')
        self._build_vectors()
        if fit:
            self.fit()
        else:
            self.render()

    def render(self):
        if self.image is None:
            self.delete('raster')
            self.delete('hud')
            return
        # Cache the full board at the current scale. Translation only moves the
        # existing canvas item; no crop/resize/PhotoImage allocation on drag.
        key = (id(self.image), self.zoom)
        if key != self._raster_key:
            if self._raster_pending is not None:
                self.after_cancel(self._raster_pending)
                self._raster_pending = None
            self._refresh_raster()
        else:
            self.coords('raster', self.ox, self.oy)
        self.delete('hud')
        self.create_text(12,12,anchor='nw',text=f'{self.zoom*100:.0f}% · Scrollen: Zoom · Ziehen: Verschieben',fill='#ffffff',tags='hud')

    def _refresh_raster(self):
        self._raster_pending = None
        if self.image is None:
            return
        size = (max(1, round(self.image.width*self.zoom)),
                max(1, round(self.image.height*self.zoom)))
        # An oversized full-board image exceeds Tk limits: defer a viewport
        # crop instead of exposing a low-resolution approximation.
        if max(size) > 8192 or size[0]*size[1] > 16_000_000:
            w, h = max(1,self.winfo_width()), max(1,self.winfo_height())
            left=max(0,math.floor(-self.ox/self.zoom));top=max(0,math.floor(-self.oy/self.zoom))
            right=min(self.image.width,math.ceil((w-self.ox)/self.zoom))
            bottom=min(self.image.height,math.ceil((h-self.oy)/self.zoom))
            if right<=left or bottom<=top:
                self.delete('raster');self._raster_key=None;return
            source=self.image.crop((left,top,right,bottom))
            size=(max(1,round((right-left)*self.zoom)),max(1,round((bottom-top)*self.zoom)))
            position=(self.ox+left*self.zoom,self.oy+top*self.zoom)
            self._raster_key=None
        else:
            source=self.image
            position=(self.ox,self.oy)
            self._raster_key=(id(self.image),self.zoom)
        part=source.resize(size,Image.Resampling.NEAREST if self.zoom>2 else Image.Resampling.BILINEAR)
        self._photo=ImageTk.PhotoImage(part,master=self)
        self.delete('raster')
        item=self.create_image(*position,anchor='nw',image=self._photo,tags='raster')
        self.tag_lower(item)

    def pan(self, event):
        dx,dy=event.x-self._mark[0],event.y-self._mark[1]
        self.move('vector',dx,dy)
        super().pan(event)

    def zoom_at(self,x,y,factor):
        old=self.zoom
        super().zoom_at(x,y,factor)
        self.scale('vector',x,y,self.zoom/old,self.zoom/old)

    def fit(self):
        if self.image is None:return
        old_zoom,old_x,old_y=self.zoom,self.ox,self.oy
        super().fit()
        self.move('vector',-old_x,-old_y)
        self.scale('vector',0,0,self.zoom/old_zoom,self.zoom/old_zoom)
        self.move('vector',self.ox,self.oy)

    def _build_vectors(self):
        if self.overlays is None or self.image is None:
            return
        bounds = self.overlays['bounds']
        if self.visible.get('mask', False):
            for ring in self.mask_shapes:
                coords = []
                for x, y in ring:
                    coords.extend((self.ox+(x-bounds[0][0])*self.image.width*self.zoom/(bounds[1][0]-bounds[0][0]),
                                   self.oy+(bounds[1][1]-y)*self.image.height*self.zoom/(bounds[1][1]-bounds[0][1])))
                if len(coords) >= 4:
                    self.create_line(*coords, fill='#45aee1', width=2, tags=('uv-vector', 'vector'))
        for name, data in self.paths.items():
            if not self.visible.get(name, False):
                continue
            for diameter, points in data:
                color = '#58e6ab' if name == 'isolation' else '#ff7191'
                if name == 'drill':
                    for x, y, cut in points:
                        if not cut: continue
                        px = (x-bounds[0][0])*self.image.width/(bounds[1][0]-bounds[0][0])
                        py = self.image.height-(y-bounds[0][1])*self.image.height/(bounds[1][1]-bounds[0][1])
                        radius = diameter*self.image.width/(bounds[1][0]-bounds[0][0])*self.zoom/2
                        cx, cy = self.ox+px*self.zoom, self.oy+py*self.zoom
                        self.create_oval(cx-radius, cy-radius, cx+radius, cy+radius, outline=color, width=2, tags='vector')
                else:
                    for run in board_polylines(points, bounds, self.image.size):
                        coords = []
                        for px, py in run:
                            coords.extend((self.ox+px*self.zoom, self.oy+py*self.zoom))
                        self.create_line(*coords, fill=color, width=2, tags='vector')


def mask_opening_geometry(out, clearance_mm=0, inspect_flip_x=False, inspect_flip_y=False,
                          board_bounds=None):
    """Gerber-derived mask openings in board mm; inspection flips never change printer output.

    Clearance approximates the raster MinFilter's square pixel dilation (35 µm pitch).
    """
    if not math.isfinite(clearance_mm) or not 0 <= clearance_mm <= 2:
        raise ValueError('UV pad clearance must be finite and between 0 and 2 mm')
    out = Path(out)
    manifest = json.loads((out/'manifest.json').read_text(encoding='utf-8'))
    filename = manifest['files']['mask']
    matches = list((out/'input').rglob(filename))
    if len(matches) != 1:
        raise ValueError(f'Mask Gerber: expected one {filename}, found {len(matches)}')
    dark, clear = [], []
    for obj in GerberFile.open(matches[0]).objects:
        for primitive in obj.to_primitives():
            geometry = primitive_geometry(primitive)
            (dark if primitive.polarity_dark else clear).append(geometry)
    opening = unary_union(dark)
    if clear:
        opening = opening.difference(unary_union(clear))
    if clearance_mm:
        opening = opening.buffer(math.ceil(clearance_mm / .035) * .035, cap_style='square', join_style='mitre')
    if inspect_flip_x or inspect_flip_y:
        bounds = board_bounds or manifest.get('outline_bbox_mm')
        if bounds is None:
            raise ValueError('Inspection flip requires board bounds')
        ((xmin, ymin), (xmax, ymax)) = bounds
        opening = scale(opening, -1 if inspect_flip_x else 1,
                        -1 if inspect_flip_y else 1,
                        origin=((xmin+xmax)/2, (ymin+ymax)/2))
    return opening


def mask_geometry(out, clearance_mm=0, inspect_flip_x=False, inspect_flip_y=False,
                  board_bounds=None):
    """Closed vector rings (including holes) for the board-aligned UV overlay."""
    return list(boundary_lines(mask_opening_geometry(
        out, clearance_mm, inspect_flip_x, inspect_flip_y, board_bounds)))
