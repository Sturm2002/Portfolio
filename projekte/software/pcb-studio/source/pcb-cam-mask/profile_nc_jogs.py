"""Read-only profile and review-only path-block ordering of serialized NC."""
import json
import math
import shutil
import sys
from collections import Counter
from pathlib import Path


def blocks(text):
    lines = text.splitlines(keepends=True)
    starts = [i for i, line in enumerate(lines) if line.startswith('G0 X')]
    if not starts:
        return lines, [], []
    end = next((i for i in range(starts[-1] + 1, len(lines)) if lines[i].startswith('M2')), len(lines))
    # The footer starts at the second retract after the last path.
    footer = next((i for i in range(starts[-1] + 1, end) if lines[i].startswith('G0 Z') and
                   any(s.startswith('M2') for s in lines[i+1:end+1]) and
                   not any(s.startswith('G0 X') for s in lines[i+1:end])), None)
    if footer is None:
        raise ValueError('Missing footer')
    # Include path retract/M5 but exclude redundant footer retract/M5.
    last_end = footer + 2
    if lines[last_end].startswith('G0 Z'):
        pass
    else:
        raise ValueError('Unexpected path ending')
    return lines[:starts[0]], [lines[a:b] for a,b in zip(starts, starts[1:] + [last_end])], lines[last_end:]


def xy(line):
    words = line.split()
    return tuple(float(next(w[1:] for w in words if w.startswith(axis))) for axis in 'XY')


def endpoint(part):
    start = xy(part[0])
    x, y = start
    for line in part:
        if line.startswith(('G0 X', 'G1 X', 'G1 Y')):
            words = line.split()
            x = float(next((w[1:] for w in words if w.startswith('X')), x))
            y = float(next((w[1:] for w in words if w.startswith('Y')), y))
    return x, y


def metric(parts):
    return sum(math.dist(endpoint(a), xy(b[0])) for a,b in zip(parts, parts[1:]))


def reorder(parts):
    rest = list(enumerate(parts))
    result = [rest.pop(0)[1]]
    while rest:
        end = endpoint(result[-1])
        index = min(range(len(rest)), key=lambda j: (math.dist(end, xy(rest[j][1][0])), rest[j][0]))
        result.append(rest.pop(index)[1])
    return result


def main(source, destination):
    source, destination = Path(source), Path(destination)
    manifest = json.loads((source/'manifest.json').read_text())
    destination.mkdir(parents=True, exist_ok=True)
    for file in source.iterdir():
        if file.is_file() and file.suffix != '.nc':
            shutil.copy2(file, destination/file.name)
    shutil.copytree(source/'input', destination/'input', dirs_exist_ok=True)
    reports = []
    for file in sorted(source.glob('*.nc')):
        prefix, parts, suffix = blocks(file.read_text())
        if not parts:
            shutil.copy2(file, destination/file.name)
            continue
        ordered = reorder(parts) if 'isolation' in file.name else parts
        (destination/file.name).write_text(''.join(prefix + [line for part in ordered for line in part] + suffix))
        original, improved = metric(parts), metric(ordered)
        assert Counter(tuple(p) for p in parts) == Counter(tuple(p) for p in ordered)
        reports.append(dict(file=file.name, paths=len(parts), rapid_xy_before_mm=round(original, 3),
                            rapid_xy_after_mm=round(improved, 3), saved_mm=round(original-improved, 3)))
    print(json.dumps(reports, indent=2))

if __name__ == '__main__':
    main(*sys.argv[1:])
