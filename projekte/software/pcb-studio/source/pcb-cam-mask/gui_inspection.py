"""Input admission and lightweight G-code inspection for GUI."""
import re
import zipfile
from collections import Counter
from pathlib import Path

NC_EXTENSIONS = {'.nc', '.gcode', '.tap'}


def dropped_path(tcl, data):
    parts = tcl.splitlist(data)
    if len(parts) != 1:
        raise ValueError('Bitte genau eine ZIP- oder NC-Datei ablegen')
    path = Path(parts[0])
    if not path.is_file() or path.suffix.lower() not in ({'.zip'} | NC_EXTENSIONS):
        raise ValueError('Nur vorhandene .zip, .nc, .gcode oder .tap Dateien')
    return path


def zip_inventory(path):
    with zipfile.ZipFile(path) as z:
        members = [m for m in z.infolist() if not m.is_dir()]
        if not members or len(members)>1000 or sum(m.file_size for m in members)>100_000_000:
            raise ValueError('ZIP ist leer oder zu groß')
        counts = Counter(Path(m.filename).suffix.lower() for m in members)
        names = [m.filename for m in members]
        for ext in ('.gtl', '.gko', '.gts'):
            if counts[ext] != 1:
                raise ValueError(f'{ext}: genau eine Datei nötig, gefunden {counts[ext]}')
        if counts['.drl'] + counts['.xln'] == 0:
            raise ValueError('Keine Excellon-Bohrdatei')
        return names


def inspect_gcode(lines):
    modes = set()
    bounds = {axis: [float('inf'), float('-inf')] for axis in 'XYZ'}
    flags = set()
    clean = []
    for index, raw in enumerate(lines, 1):
        code = re.sub(r'\([^)]*\)|;.*', '', raw.upper()).strip()
        if not code: continue
        clean.append(code)
        words = re.findall(r'([A-Z])\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+))', code)
        for letter,value in words:
            if letter == 'G':
                mode = float(value)
                if mode in (0,1,2,3,20,21,90,91):modes.add('G'+value)
                if mode in (2,3): flags.add('Bögen: 2D-Vorschau unvollständig')
                if mode in (91,): flags.add('Relative Koordinaten: manuell prüfen')
            if letter == 'M' and float(value) in (3,4):flags.add('Spindelstart enthalten')
            if letter in bounds:
                v=float(value)
                bounds[letter][0]=min(bounds[letter][0],v)
                bounds[letter][1]=max(bounds[letter][1],v)
        if '$' in code or '%' in code: flags.add('Sender-Sonderbefehl: manuell prüfen')
    return {'nonempty_lines':len(clean),'modes':sorted(modes),'flags':sorted(flags),
            'literal_coordinate_ranges':{a:v for a,v in bounds.items() if v[0]!=float('inf')}}
