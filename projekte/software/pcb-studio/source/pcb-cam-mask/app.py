"""Desktop GUI for candidate PCB CAM, preview and guarded GRBL serial control."""
import hashlib
import io
import json
import math
import queue
import shutil
import re
import threading
import tkinter as tk
from pathlib import Path
from tkinter import filedialog, messagebox, ttk

from PIL import Image, ImageTk
from gerbonara import GerberFile
import resvg_py
from serial.tools import list_ports

from grbl_sender import GrblSender
from job_estimate import estimate_jobs, format_duration
from studio_features import PARAMETERS, copper_preview, parse_settings, validate_parameter
import studio_ui
from gui_inspection import dropped_path, inspect_gcode, zip_inventory
from tkinterdnd2 import DND_FILES, TkinterDnD
import pcb_cam_mask

from overlay_data import load_overlays
from interactive_preview import mask_geometry
from tool_profiles import DrillBit, DrillInventory, plan_drilling
from cam_parameters import validate_generation
from inventory_store import startup_inventory, set_inventory_path


def drill_job_diameter(path):
    match = re.fullmatch(r'drill_([0-9]+(?:\.[0-9]+)?)mm\.nc', Path(path).name, re.I)
    return float(match.group(1)) if match else None


def drill_depth_for_board(board_thickness, copper_thickness, manual_z, top_surface_z):
    board, copper, manual = map(float, (board_thickness, copper_thickness, manual_z))
    if not all(map(math.isfinite, (board, copper, manual))) or board <= 0 or copper < 0:
        raise ValueError('Platine muss > 0 mm, Kupfer ≥ 0 mm und Z endlich sein')
    if top_surface_z is None:
        return manual
    reference = float(top_surface_z)
    if not math.isfinite(reference): raise ValueError('Z-Referenz muss endlich sein')
    return reference - board


def overlay_job_paths(out, tool_dia, origin=(0., 0.)):
    """Read generated XY jobs and map board-relative NC into Gerber coordinates."""
    result = {'isolation': [], 'drill': []}
    for path in sorted(Path(out).glob('*.nc')):
        group = 'drill' if path.name.lower().startswith('drill_') else 'isolation' if 'isolation' in path.name.lower() else None
        if group is None:
            continue
        match = re.search(r'drill_([\d.]+)mm', path.name.lower())
        diameter = float(match.group(1)) if match else float(tool_dia)
        points = []
        x = y = 0.
        absolute = True
        for line in path.read_text(encoding='ascii', errors='replace').splitlines():
            code = re.sub(r'\([^)]*\)|;.*', '', line.upper())
            if re.search(r'(?<!\d)G91(?!\d)', code): absolute = False
            if re.search(r'(?<!\d)G90(?!\d)', code): absolute = True
            move = re.search(r'(?<!\d)G0?[01](?!\d)', code)
            if move:
                mx = re.search(r'X([-+\d.]+)', code)
                my = re.search(r'Y([-+\d.]+)', code)
                if mx: x = float(mx.group(1)) if absolute else x+float(mx.group(1))
                if my: y = float(my.group(1)) if absolute else y+float(my.group(1))
                points.append((x+origin[0], y+origin[1], move.group().startswith('G1')))
        result[group].append((diameter, points))
    return result

BASE = Path(__file__).resolve().parent
SELECTION_PATH = Path.home()/'.pcb-cam-mask-tool-selection.json'


class App:
    def __init__(self, root):
        self.root = root
        self.base=BASE
        self.root.title('PCB Studio · GRBL / UV')
        self.root.geometry('1320x840')
        self.root.minsize(900,600)
        self.sender = None
        self._status_timer = None
        self.events = queue.Queue()
        self.worker = None
        self.cancel = threading.Event()
        self.job = None
        self.preview = None
        self._preview_loaded = False
        self._active_stream = False
        self.inputs = {}
        self.tool_inventory = DrillInventory([])
        self.current_job_index = None
        self._settings_snapshot={}
        self._settings_capture=None
        self._settings_after=None
        self._settings_pending=None
        self._settings_session=None
        self.make_ui()
        try:
            inventory_path,inventory=startup_inventory()
            self.tool_inventory=inventory
            self.profile_path.set(str(inventory_path))
            self.refresh_tool_profiles()
        except (OSError, ValueError) as exc:
            self.profile_path.set('Inventar nicht geladen: '+str(exc))
            self.log('Inventar nicht geladen: '+str(exc))
        self.ensure_preview_profile()
        self.restore_tool_selection()
        self.root.protocol('WM_DELETE_WINDOW', self.close)
        self.root.after(100, self.poll)

    def make_ui(self):
        studio_ui.build(self)

    def jog(self,axis,sign):
        if not self.sender or self.sender.state!='Idle':
            return messagebox.showwarning('Jog','Nur bei verbundenem Idle-Zustand')
        if self._active_stream:return messagebox.showwarning('Jog','Stream-Zustand zunächst klären')
        try:
            distance=float(self.jog_step.get());feed=float(self.jog_feed.get())
            if not (0 < distance <= 5 and 0 < feed <= 500):raise ValueError('Jog: 0 < Schritt ≤ 5 mm und 0 < F ≤ 500')
        except ValueError as e:return messagebox.showerror('Jog',str(e))
        cmd=f'$J=G21G91{axis}{sign*distance:.3f}F{feed:.1f}'
        if messagebox.askyesno('Jog – Freiraum geprüft?',f'{cmd}\nKoordinaten und freie Strecke physisch geprüft?'):
            self.issue(cmd)

    def on_drop(self,event):
        try:
            path=dropped_path(self.root.tk,event.data)
            if path.suffix.lower()=='.zip':
                self.load_source(path)
            else:
                self.load_job_path(path)
        except Exception as e:
            messagebox.showerror('Datei ablegen',str(e))

    def load_source(self,path):
        if self.worker and self.worker.is_alive():raise ValueError('Während Übertragung keine Quelle wechseln')
        names=zip_inventory(path)
        self.source.set(str(path))
        self.dropzone.configure(text=f'{path.name}\nGerber-Paket geladen · Werkzeugpfade noch nicht erzeugt')
        self.inventory.set(f'{path.name} · {len(names)} Dateien · '+', '.join(Path(n).suffix.upper() for n in names if Path(n).suffix.lower() in ('.gtl','.gbl','.gko','.gts','.gbs','.drl')))
        self.progress.set('Eingabe geladen; CAM noch nicht generiert')
        self.prepare_info.set(f'{path.name} · Top-Kupfer als Eingabevorschau; noch keine Werkzeugpfade.')
        self.log('ZIP geladen: '+str(path))
        try:
            image=copper_preview(path)
            image.thumbnail((920,690))
            self.gerber_view.set_image(image)
        except Exception as e:
            self.gerber_view.image=None;self.gerber_view.render()
            self.log('Gerber-Vorschau: '+str(e))

    def select_output_job(self,event=None):
        if self.worker and self.worker.is_alive():return
        if self._active_stream:return
        name=self.job_list.get()
        path=Path(self.output.get())/name
        if path.is_file():
            self.job_path.set(str(path))
            self.job=None
            self._preview_loaded=False
            self.current_job_index=None
            self.load_path(path)

    def pick(self,var,kind):
        path=filedialog.askdirectory() if kind=='dir' else filedialog.askopenfilename(filetypes=[('Gerber ZIP','*.zip')])
        if path:
            if kind=='zip':
                try:self.load_source(Path(path))
                except Exception as e:messagebox.showerror('ZIP',str(e))
            else:var.set(path)

    def pick_uvtools(self):
        path=filedialog.askopenfilename(filetypes=[('UVtools CLI','UVtoolsCmd.exe'),('Executables','*.exe')])
        if path:self.uvtools_cmd.set(path)

    def pick_job(self):
        path=filedialog.askopenfilename(filetypes=[('GRBL G-Code','*.nc *.gcode *.tap')])
        if path:self.load_job_path(Path(path))

    def ports(self):
        self.port_combo['values']=[x.device for x in list_ports.comports()]

    def load_tool_profiles(self):
        path=filedialog.askopenfilename(filetypes=[('Werkzeugprofile JSON','*.json')])
        if not path:return
        try:
            inventory=DrillInventory.load(path)
            set_inventory_path(path)
            self.tool_inventory=inventory
            self.profile_path.set(str(Path(path).resolve()))
            self.refresh_tool_profiles()
            self.invalidate_generated_jobs()
        except (OSError, ValueError) as e:messagebox.showerror('Werkzeugprofile',str(e))

    def save_tool_profiles(self):
        path=filedialog.asksaveasfilename(defaultextension='.json',filetypes=[('Werkzeugprofile JSON','*.json')])
        if not path:return
        try:
            self._persist_profile_overrides(path)
            set_inventory_path(path)
        except (OSError, ValueError) as e:messagebox.showerror('Werkzeugprofile',str(e))

    def save_profile_overrides(self):
        path=getattr(self,'profile_path',None)
        current=path.get() if path is not None else ''
        if not current or not Path(current).is_file():
            return self.save_tool_profiles()
        if not messagebox.askyesno('Profil speichern','Projektänderungen dauerhaft in der geladenen Werkzeugdatei speichern?'):
            return
        try:self._persist_profile_overrides(current)
        except (OSError, ValueError) as e:messagebox.showerror('Werkzeugprofile',str(e))

    def _persist_profile_overrides(self,path):
        bits=list(self.tool_inventory.bits)
        selected=getattr(self,'_selected_profile_id',None)
        if selected:
            index=next((i for i,bit in enumerate(bits) if bit.id==selected),None)
            if index is None:raise ValueError('Ausgewähltes Profil nicht mehr im Inventar')
            bit=bits[index]
            values={'feed_mm_min':float(self.inputs['feed'].get()),
                    'plunge_mm_min':float(self.inputs['plunge'].get()),
                    'spindle_rpm':int(self.inputs['rpm'].get())}
            if abs(float(self.inputs['tool-dia'].get())-bit.diameter_mm)>1e-9:
                raise ValueError('Werkzeug-Ø ist physisch: im Geräteeditor ändern, nicht als Projekt-Override speichern')
            bits[index]=bit.with_overrides(**values)
        candidate=DrillInventory(bits)
        candidate.save(path)
        self.tool_inventory=candidate
        self.profile_path.set(str(path))
        if selected:
            self._profile_baseline={key:self.inputs[key].get() for key in ('tool-dia','feed','plunge','rpm')}
            self.update_profile_overrides()
        self.refresh_tool_profiles()


    def ensure_preview_profile(self):
        if any(bit.operation == 'mill' for bit in self.tool_inventory.bits):
            return
        template = DrillBit('CAM-Vorschau (kein Werkzeug)', .2, 0, 100, 40, 10000, 2,
                            operation='mill')
        self.tool_inventory = DrillInventory([*self.tool_inventory.bits, template])
        self.refresh_tool_profiles()
        self.profile_list.current(len(self.tool_inventory.bits)-1)

    def restore_tool_selection(self):
        try:
            saved = json.loads(SELECTION_PATH.read_text(encoding='utf-8')).get('id')
        except (OSError, ValueError, AttributeError):
            saved = None
        ids = [bit.id for bit in self.tool_inventory.bits]
        if not ids:return
        if saved in ids:index=ids.index(saved)
        elif len(ids)==1:index=0
        elif saved is None or saved=='CAM-Vorschau (kein Werkzeug)':
            index=next((i for i,bit in enumerate(self.tool_inventory.bits) if bit.id=='CAM-Vorschau (kein Werkzeug)'),-1)
        else:index=-1
        if index>=0:
            self.profile_list.current(index)
            self.select_tool_profile()
        else:
            self.profile_list.set('')

    def refresh_tool_profiles(self):
        self.profile_list['values']=[f'{bit.id} · Ø {bit.diameter_mm:g} mm · Bestand {bit.stock_count}' for bit in self.tool_inventory.bits]

    def select_tool_profile(self, event=None):
        index = self.profile_list.current()
        if index < 0 or index >= len(self.tool_inventory.bits): return
        bit = self.tool_inventory.bits[index]
        self._selected_profile_id = bit.id
        try:
            SELECTION_PATH.write_text(json.dumps({'id': bit.id}), encoding='utf-8')
        except OSError as exc:
            self.log('Werkzeugauswahl nicht gespeichert: '+str(exc))
        self._applying_profile = True
        try:
            for key, value in vars(bit).items():
                if key in self.profile_fields:self.profile_fields[key].set('' if value is None else (f'{value:g}' if isinstance(value,float) else value))
            mapping = {'tool-dia': bit.diameter_mm, 'feed': bit.feed_mm_min,
                       'plunge': bit.plunge_mm_min, 'rpm': bit.spindle_rpm}
            self._profile_baseline = {key: f'{value:g}' for key, value in mapping.items()}
            for key, value in self._profile_baseline.items(): self.inputs[key].set(value)
        finally:
            self._applying_profile = False
        self.update_profile_overrides()
        self.invalidate_generated_jobs()

    def profile_override(self, key):
        baseline = getattr(self, '_profile_baseline', {}).get(key)
        current = self.inputs[key].get()
        return (baseline, current) if baseline is not None and current != baseline else None

    def update_profile_overrides(self, *args):
        if getattr(self, '_applying_profile', False): return
        for key, label in getattr(self, 'profile_dirty_labels', {}).items():
            change = self.profile_override(key)
            label.configure(text=f'{change[0]} → {change[1]}' if change else '',
                            foreground='#ed9129' if change else '#8a9a91')

    def invalidate_generated_jobs(self):
        if not hasattr(self, 'job_list'): return
        self.job = None
        self._preview_loaded = False
        self.current_job_index = None
        self.job_list['values'] = ()
        self.job_list.set('')
        self.preview_summary.set('Profil geändert · Werkzeugpfade erneut erzeugen und prüfen.')

    def add_tool_profile(self):
        try:
            fields=self.profile_fields
            optional=lambda key:float(fields[key].get()) if key in fields and fields[key].get().strip() else None
            bit=DrillBit(id=fields['id'].get(),diameter_mm=float(fields['diameter_mm'].get()),
                         stock_count=int(fields['stock_count'].get()),feed_mm_min=float(fields['feed_mm_min'].get()),
                         plunge_mm_min=float(fields['plunge_mm_min'].get()),spindle_rpm=int(fields['spindle_rpm'].get()),
                         max_depth_mm=float(fields['max_depth_mm'].get()),tool_length_mm=optional('tool_length_mm'),
                         max_feed_mm_min=optional('max_feed_mm_min'),max_plunge_mm_min=optional('max_plunge_mm_min'),
                         operation=fields['operation'].get() if 'operation' in fields else 'drill',
                         stepover_mm=optional('stepover_mm'))
            self.tool_inventory=DrillInventory([b for b in self.tool_inventory.bits if b.id != bit.id]+[bit])
            self.refresh_tool_profiles()
        except (ValueError, TypeError) as e:messagebox.showerror('Werkzeugprofil',str(e))

    def remove_tool_profile(self):
        index=self.profile_list.current()
        if index < 0:return
        self.tool_inventory=DrillInventory([b for i,b in enumerate(self.tool_inventory.bits) if i != index])
        self.refresh_tool_profiles()

    def log(self,s):
        self.logbox.configure(state='normal');self.logbox.insert('end',s+'\n')
        self.logbox.see('end');self.logbox.configure(state='disabled')

    def generate(self):
        if self.worker and self.worker.is_alive():return
        if self._active_stream:return messagebox.showwarning('CAM','Laufenden Stream erst sicher beenden')
        if not self.source.get():return messagebox.showwarning('Gerber','ZIP zuerst ablegen oder wählen')
        if self.profile_list.current() < 0:
            return messagebox.showwarning('Werkzeug', 'Vor CAM-Erzeugung ein Werkzeugprofil auswählen')
        try:
            if Path(self.source.get()).suffix.lower()=='.zip':zip_inventory(Path(self.source.get()))
            values=validate_generation({key:var.get() for key,var in self.inputs.items()})
            uvtools=self.uvtools_cmd.get().strip() or None
            if uvtools and not Path(uvtools).is_file():
                raise ValueError('UVtoolsCmd.exe nicht gefunden')
            selected=self.tool_inventory.bits[self.profile_list.current()]
            if selected.operation!='mill':raise ValueError('Top-Isolation erfordert ein Fräsprofil, kein Bohrprofil')
            # Zero stock still permits review-only NC candidates; streaming is gated separately.
            if abs(float(self.inputs['tool-dia'].get())-selected.diameter_mm)>1e-9:
                raise ValueError('Werkzeug-Ø weicht vom physischen Profil ab; im Geräteeditor ändern')
            if float(self.inputs['feed'].get())>selected.max_feed_mm_min:
                raise ValueError('Vorschub über Max. Vorschub des Profils')
            if float(self.inputs['plunge'].get())>selected.max_plunge_mm_min:
                raise ValueError('Z-Vorschub über Max. Z-Vorschub des Profils')
            if abs(float(self.inputs['cut-z'].get()))>selected.max_depth_mm:
                raise ValueError('Isolations-Z überschreitet Max. Tiefe des Profils')
            board=values['board-thickness'];copper=values['copper-thickness']
            reference=values['top-z-reference']
            drill_z=drill_depth_for_board(board,copper,values['drill-z'],reference)
            clearance=values['uv-pad-clearance']
            p=pcb_cam_mask.argparse.Namespace(input=self.source.get(),output=self.output.get(),
                 tool_dia=values['tool-dia'],safe_z=values['safe-z'],
                 cut_z=values['cut-z'],drill_z=drill_z,
                 feed=values['feed'],plunge=values['plunge'],
                 rpm=values['rpm'],exposure_s=values['exposure-s'],
                 uv_power=values['uv-power'],mask_margin=2,uv_pad_clearance_mm=clearance,
                 flip_x=self.flip_x.get(),flip_y=self.flip_y.get(),
                 uvtools_cmd=uvtools)
        except ValueError as e:
            messagebox.showerror('Parameter',str(e));return
        def task():
            try:
                pcb_cam_mask.run(p)
                metadata=Path(p.output)/'mask_settings.json'
                settings=json.loads(metadata.read_text(encoding='utf-8'))
                settings['board_thickness_mm']=board
                settings['copper_thickness_mm']=copper
                settings['drill_z_reference']=(f'top surface Z={reference:g} mm; drill Z derived from board thickness' if reference is not None else 'unknown; drill Z entered manually, thickness metadata only')
                metadata.write_text(json.dumps(settings,indent=2),encoding='utf-8')
                self.events.put(('generated',p.output))
            except Exception as e:self.events.put(('error',str(e)))
        self.worker=threading.Thread(target=task,daemon=True);self.worker.start()
        self.progress.set('Generiere …')

    def generated(self,out):
        self.job_path.set(str(Path(out)/'top_isolation_REVIEW.nc'))
        jobs=sorted(p.name for p in Path(out).glob('*.nc'))
        self.job_list['values']=jobs
        self.job_list.set('top_isolation_REVIEW.nc')
        self.job = None
        self._preview_loaded = False
        self.progress.set('Kandidaten erzeugt; NICHT auf Maschine verifiziert')
        self.log('CAM fertig: '+out)
        overlays=load_overlays(out)
        paths=overlay_job_paths(out, overlays['tool_dia'], overlays['origin'])
        self.overlay_view.set_overlays(overlays, paths, mask_geometry(
            out, float(self.inputs['uv-pad-clearance'].get()),
            self.flip_x.get(), self.flip_y.get(), overlays['bounds']))
        drills=paths['drill']
        try:
            assigned=plan_drilling([dia for dia,_ in drills],self.tool_inventory,float(self.inputs['board-thickness'].get()),0)
            assignment=', '.join(f'Ø {s.nominal_diameter_mm:g} → {s.bit.id}' for s in assigned) or 'keine Bohrjobs'
        except ValueError as exc:assignment='UNZUORDNETE Kandidaten: '+str(exc)
        self.overlay_legend.set('Bohrer: '+assignment+' · UV: Gerber-Geometrie, keine PNG-Anzeige')
        self.update_overlay_visibility()
        self.load_path(Path(out)/'top_isolation_REVIEW.nc')
        try:
            jobs=estimate_jobs(out)
            total=sum(j['minutes_lower_bound'] for j in jobs.values())
            detail='\n'.join(f'{name}: ≥ {format_duration(item["minutes_lower_bound"])}' for name,item in jobs.items())
            meta=json.loads((Path(out)/'mask_settings.json').read_text(encoding='utf-8'))
            native=meta.get('pwma')
            uv=f'PWMA: {Path(native["path"]).name} · {native["layers"]} Layer · {format_duration(native["exposure_seconds"]/60)} (UVtools rückgelesen; Druckertest offen)' if native else 'PWMA NICHT erzeugt: UVtoolsCmd nicht verfügbar oder Konvertierung fehlgeschlagen; PNG ist nur Vorschau'
            self.preview_summary.set(f'Fräsen/Bohren: ≥ {format_duration(total)} (ohne Beschleunigung und Werkzeugwechsel)\n{detail}\n\nUV: {uv} · {meta["requested_uv_power_percent"]}% nur Metadaten')
            self.tabs.select(1)
        except Exception as e:
            self.preview_summary.set('Schätzung nicht verfügbar: '+str(e))
            self.log('Schätzung: '+str(e))

    def update_overlay_visibility(self):
        self.overlay_view.visible={key:var.get() for key,var in self.overlay_switches.items()}
        self.overlay_view.refresh()

    def load_path(self,path):
        text=path.read_text(encoding='ascii',errors='replace').splitlines()
        xy=[];x=y=0.0;absolute=True
        for line in text:
            code=re.sub(r'\([^)]*\)|;.*','',line.upper())
            if re.search(r'(?<!\d)G91(?!\d)',code):absolute=False
            if re.search(r'(?<!\d)G90(?!\d)',code):absolute=True
            match=re.search(r'(?<!\d)G0?[01](?!\d)',code)
            if match:
                mx=re.search(r'X([-+\d.]+)',code);my=re.search(r'Y([-+\d.]+)',code)
                if mx:x=float(mx.group(1)) if absolute else x+float(mx.group(1))
                if my:y=float(my.group(1)) if absolute else y+float(my.group(1))
                xy.append((x,y,match.group().startswith('G1')))
        self.path_points=xy
        match=re.search(r'drill_([\d.]+)mm',path.name.lower())
        if match:diameter=float(match.group(1))
        elif 'isolation' in path.name.lower():
            try:diameter=float(self.inputs['tool-dia'].get())
            except ValueError:diameter=.2
        else:diameter=0.
        self.overlay_view.render()
        return text

    def fit_path(self):
        self.overlay_view.fit()

    def draw_path(self):
        self.overlay_view.render()

    def connect(self):
        if self.sender:return
        try:
            self.sender=GrblSender(self.port.get())
            self.status.set('Verbunden – Zustand unbekannt')
            self.realtime('?')
            self._status_timer=self.root.after(200,self.status_tick)
        except Exception as e:messagebox.showerror('COM',str(e))

    def status_tick(self):
        if not self.sender:return
        try:self.sender.send_realtime('?')
        except Exception as e:self.log('Statusabfrage: '+str(e))
        self._status_timer=self.root.after(500,self.status_tick)

    def disconnect(self):
        if self.sender and self._active_stream:
            self.cancel.set()
            try:self.sender.send_realtime('!')
            except Exception:pass
            return messagebox.showwarning('Aktiver Stream','Feed Hold gesendet. Nach Stillstand/Statusprüfung Reset bzw. Freigabe bewusst durchführen, bevor du trennst.')
        if self.sender and (self.worker and self.worker.is_alive()):
            self.cancel.set()
            try:self.sender.send_realtime('!')
            except Exception:pass
            return messagebox.showwarning('Aktiver Befehl','Feed Hold gesendet. Verbindung erst nach Ende des Befehls/Streams trennen; Maschinenzustand prüfen.')
        if self._status_timer:
            self.root.after_cancel(self._status_timer)
            self._status_timer=None
        if self.sender:self.sender.close();self.sender=None
        self._settings_pending=None
        self._settings_session=None
        self._settings_snapshot={}
        self._settings_capture=None
        self._settings_after=None
        self.settings_state.set('Getrennt · Einstellungen erneut lesen vor jeder Änderung.')
        self.status.set('Getrennt')
        self.position.set('MPos: —   WPos: —')
        self._active_stream=False

    def realtime(self,char):
        if not self.sender:return
        try:
            self.sender.send_realtime(char)
            if char=='\x18':
                self._active_stream=False
                self._settings_snapshot={};self._settings_session=None
                self.settings_state.set('Reset: Einstellungen erneut lesen')
            self.log('RT '+repr(char))
        except Exception as e:self.log(str(e))

    def issue(self,cmd):
        if not self.sender:return messagebox.showwarning('COM','Nicht verbunden')
        if self.worker and self.worker.is_alive():return messagebox.showwarning('Busy','Sender arbeitet')
        if self._active_stream:return messagebox.showwarning('Stream angehalten','Vor weiteren Befehlen Zustand prüfen und bei Bedarf bewusst Reset senden')
        if self._settings_after and cmd not in ('$$',f'${self._settings_pending[0]}={self._settings_pending[1]}' if self._settings_pending else ''):
            return messagebox.showwarning('EEPROM','Einstellungs-Lese-/Schreibvorgang läuft')
        if self._settings_session is self.sender and cmd.startswith('$') and cmd not in ('$$',f'${self._settings_pending[0]}={self._settings_pending[1]}' if self._settings_pending else ''):
            self._settings_snapshot={};self._settings_session=None
            self.settings_state.set('Manuelle $-Änderung: Einstellungen erneut lesen')
        sender=self.sender
        def task():
            try:self.events.put(('command_reply',(cmd,sender.command(cmd, timeout=180 if cmd.startswith('$H') else 12))))
            except Exception as e:self.events.put(('error',str(e)))
        self.worker=threading.Thread(target=task,daemon=True);self.worker.start()

    def read_settings(self):
        if not self.sender or self.sender.state!='Idle' or self._active_stream or (self.worker and self.worker.is_alive()):
            return messagebox.showwarning('$$','Nur bei verbundenem, freiem Idle lesen')
        self._settings_capture=[]
        self._settings_after='read'
        self._settings_snapshot={}
        self._settings_session=self.sender
        self.settings_state.set('Lese $$ …')
        self.issue('$$')

    def write_setting(self):
        if not self.sender or self.sender.state!='Idle' or self._active_stream or (self.worker and self.worker.is_alive()):
            return messagebox.showwarning('EEPROM','Nur bei verbundenem, freiem Idle schreiben')
        try:
            key=int(self.selected_setting.get())
            if key not in PARAMETERS or key not in self._settings_snapshot or self._settings_session is not self.sender:
                raise ValueError('Parameter nicht aus aktuellem $$-Lesevorgang verfügbar')
            value=validate_parameter(key,self.settings_rows[key][0].get())
            previous=self._settings_snapshot[key]
        except (ValueError,KeyError) as e:
            return messagebox.showerror('EEPROM',str(e))
        if not messagebox.askyesno('EEPROM ändern',f'${key}: {previous} → {value}\nÄndert dauerhaft das Maschinenverhalten. Mechanik und Limit-Richtung geprüft?'):
            return
        self._settings_pending=(key,value)
        self._settings_snapshot={};self._settings_session=None
        self._settings_after='write'
        self.settings_state.set(f'Schreibe ${key}={value}; warte auf Quittung …')
        self.issue(f'${key}={value}')

    def on_command_reply(self,cmd,reply):
        if cmd=='$$' and self._settings_after=='read':
            self._settings_after=None
            data=parse_settings(self._settings_capture or []) if reply=='ok' else {}
            self._settings_capture=None
            self._settings_snapshot=data
            self._settings_session=self.sender if len(data)>=3 else None
            for key,(var,_) in self.settings_rows.items():var.set(data.get(key,'—'))
            self.settings_state.set(f'{len(data)} Werte gelesen; ${self.selected_setting.get()} zum Schreiben auswählen.' if len(data)>=3 else 'Unvollständige $$-Antwort; Schreiben gesperrt.')
        elif self._settings_after=='write' and self._settings_pending and cmd.startswith('$'):
            key,value=self._settings_pending
            self._settings_after=None
            if reply!='ok':
                self._settings_pending=None
                self._settings_session=None
                self.settings_state.set('Schreiben fehlgeschlagen; erneut $$ lesen')
                self._settings_snapshot={}
            else:
                self._settings_capture=[]
                self._settings_after='verify'
                self.settings_state.set('Schreiben quittiert; lese $$ zur Prüfung …')
                self.issue('$$')
        elif cmd=='$$' and self._settings_after=='verify':
            key,value=self._settings_pending
            data=parse_settings(self._settings_capture or []) if reply=='ok' else {}
            self._settings_after=None;self._settings_capture=None;self._settings_pending=None
            self._settings_snapshot=data
            self._settings_session=self.sender if len(data)>=3 else None
            for n,(var,_) in self.settings_rows.items():var.set(data.get(n,'—'))
            if len(data)>=3 and key in data and float(data[key])==float(value):
                self.settings_state.set(f'${key}={data[key]} durch $$ rückgelesen.')
            else:self.settings_state.set('Rücklesung abweichend/fehlend! Einstellung nicht bestätigt.')

    def home(self,cmd):
        if not self.sender:return
        if self._active_stream:return messagebox.showwarning('Stream','Stream-Zustand zunächst klären')
        if self.sender.state not in ('Idle','Alarm'):
            return messagebox.showwarning('Status','Status nicht Idle/Alarm; kein Homing')
        if messagebox.askyesno('Homing – mechanische Prüfung',
             f'{cmd} bewegt Achsen autonom. Schalter, Richtung, freie Wege und Spindelversorgung geprüft?\nNur mit physischem Not-Aus und Aufsicht fortsetzen.'):
            self.issue(cmd)

    def manual_send(self):
        cmd=self.manual.get().strip()
        if cmd and messagebox.askyesno('Manuelle Steuerung',f'{cmd}\nKann Bewegung/Spindel auslösen. Wirklich senden?'):
            self.issue(cmd)

    def load_job(self):
        path=filedialog.askopenfilename(filetypes=[('G-Code','*.nc *.gcode *.tap')])
        if path:self.load_job_path(Path(path))

    def load_job_path(self,path):
        if self.worker and self.worker.is_alive():return messagebox.showwarning('Busy','Während Übertragung keinen Job wechseln')
        if self._active_stream:return messagebox.showwarning('Stream','Stream-Zustand zunächst klären')
        path=Path(path)
        self.job_path.set(str(path))
        self.job=None;self._preview_loaded=False
        try:
            text=self.load_path(path)
            self.current_job_index=None
            report=inspect_gcode(text)
            self.job=text
            self.loaded_job_path=path
            self.loaded_job_sha256=hashlib.sha256(path.read_bytes()).digest()
            self._preview_loaded=True
            self.progress.set(f"{report['nonempty_lines']} Befehlszeilen · "+(', '.join(report['flags']) or 'keine offensichtlichen Flags')+' · 2D-Preview unvollständig')
            self.log('Job geladen: '+str(path)+' | '+json.dumps(report,ensure_ascii=False))
        except Exception as e:messagebox.showerror('Datei',str(e))

    def start_job(self):
        if not self.sender or self.sender.state != 'Idle':
            return messagebox.showwarning('Maschine','Verbundenes GRBL muss Idle melden; kein Alarm-Bypass')
        if self._active_stream:return messagebox.showwarning('Stream','Vor neuem Start Zustand prüfen und bewusst Reset durchführen')
        if self.worker and self.worker.is_alive():return
        path=Path(self.job_path.get())
        if not path.is_file():return messagebox.showerror('Datei','Keine NC-Datei')
        if self.job is None or not self._preview_loaded or path != getattr(self,'loaded_job_path',None):
            return messagebox.showwarning('Vorschau','NC-Datei zuerst über „NC laden & prüfen“ laden')
        if hashlib.sha256(path.read_bytes()).digest() != self.loaded_job_sha256:
            self._preview_loaded=False
            return messagebox.showwarning('Datei verändert','NC-Datei wurde nach der Vorschau verändert: erneut laden und prüfen')
        diameter=drill_job_diameter(path)
        if diameter is not None:
            try:
                plan_drilling([diameter],self.tool_inventory,float(self.inputs['board-thickness'].get()),0)
            except (ValueError, AttributeError) as exc:
                return messagebox.showerror('Bohrer fehlt','Bohr-NC nicht zugeordnet: '+str(exc))
        else:
            profile_list=getattr(self,'profile_list',None)
            index=profile_list.current() if profile_list is not None else -1
            selected=self.tool_inventory.bits[index] if 0 <= index < len(self.tool_inventory.bits) else None
            if selected is None or selected.operation != 'mill' or selected.stock_count < 1:
                return messagebox.showerror('Fräser fehlt','Fräs-NC benötigt ein ausgewähltes, vorrätiges Fräsprofil; Vorschauprofile sind nicht streambar')
        if not messagebox.askyesno('Start – physische Freigabe',
            'Werkzeugpfad, Z-Null, Freiraum, Spannmittel, Fräser, Drehzahl und Not-Aus physisch geprüft?\nDer Stream kann Spindel und Achsen starten.'):
            return
        self.cancel.clear()
        self._active_stream=True
        sender=self.sender
        job=tuple(self.job)
        def task():
            try:
                result=sender.stream(job,lambda i,n,line,reply:self.events.put(('progress',(i,n,line,reply))),self.cancel)
                self.events.put(('stream_finished',result))
            except Exception as e:
                try:sender.send_realtime('!')
                except Exception:pass
                self.events.put(('stream_error',str(e)))
        self.worker=threading.Thread(target=task,daemon=True);self.worker.start()

    def stop_job(self):
        self.cancel.set()
        self.realtime('!')
        self.progress.set('Feed hold angefordert; Maschinenzustand prüfen')

    def poll(self):
        try:
            while True:
                kind,value=self.events.get_nowait()
                if kind=='generated':self.generated(value)
                elif kind=='stream_finished':
                    self._active_stream=(not value.startswith('Completed:'))
                    self.log(value)
                elif kind=='stream_error':
                    self._active_stream=True
                    self.log('STREAM GESTOPPT: '+value+' · mögliche gepufferte Bewegung: Feed Hold, Zustand prüfen, dann Reset.')
                    messagebox.showerror('Stream abgebrochen',value)
                elif kind=='progress':
                    i,n,line,reply=value;self.progress.set(f'{i}/{n} {reply} – {line}')
                elif kind=='error':
                    if self._settings_after:
                        self._settings_after=None;self._settings_pending=None;self._settings_capture=None;self._settings_snapshot={};self._settings_session=None
                        self.settings_state.set('Kommunikationsfehler; Einstellungen erneut lesen')
                    self.log('FEHLER: '+value);messagebox.showerror('Fehler',value)
                elif kind=='command_reply':
                    cmd,reply=value
                    self.log(f'{cmd} -> {reply}')
                    if cmd=='$$':
                        try:
                            while True:
                                line=self.sender.messages.get_nowait()
                                self.log(line)
                                if self._settings_capture is not None and line.startswith('$') and '=' in line:
                                    self._settings_capture.append(line)
                        except queue.Empty:pass
                    self.on_command_reply(cmd,reply)
                else:self.log(value)
        except queue.Empty:pass
        if self.sender:
            try:
                while True:
                    line=self.sender.messages.get_nowait();self.log(line)
                    if self._settings_capture is not None and line.startswith('$') and '=' in line:
                        self._settings_capture.append(line)
                    if line.startswith('<'):
                        self.status.set(line[1:].split('|')[0])
                        fields={part.split(':',1)[0]:part.split(':',1)[1] for part in line.strip('<>').split('|')[1:] if ':' in part}
                        self.position.set('   '.join(f'{name}: {fields[name]}' for name in ('MPos','WPos','Pn') if name in fields) or 'MPos: —   WPos: —')
                    if line.startswith('ALARM:'):self.status.set('Alarm')
            except queue.Empty:pass
        self.root.after(100,self.poll)

    def close(self):
        if self._active_stream and self.sender:
            self.cancel.set()
            try:self.sender.send_realtime('!')
            except Exception:pass
            return messagebox.showwarning('Stream war aktiv','Feed Hold gesendet. Erst nach Maschinenstillstand/Statusprüfung bewusst Reset und Verbindung trennen.')
        if self.worker and self.worker.is_alive() and self.sender:
            self.cancel.set()
            try:self.sender.send_realtime('!')
            except Exception:pass
            return messagebox.showwarning('Aktiver Befehl','Feed Hold gesendet. Erst nach Stillstand und beendeter Übertragung schließen.')
        self.cancel.set();self.disconnect();self.root.destroy()


if __name__=='__main__':
    root=TkinterDnD.Tk();App(root);root.mainloop()
