"""Validated drill inventory and fail-closed Excellon nominal-diameter planning.

Example bit sizes (0.1, 0.2, 0.5, 1, 2, 4 mm) are not preloaded stock.
The caller must supply measured board thickness and explicit matching tolerance.
"""

from dataclasses import asdict, dataclass, replace
import json
import math
from pathlib import Path
from cam_parameters import validate_parameter


def _bounded(name, value, minimum, maximum):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or not minimum <= value <= maximum:
        raise ValueError(f'{name} must be within [{minimum}, {maximum}]')


def _positive(name, value):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value <= 0:
        raise ValueError(f'{name} must be finite and positive')


@dataclass(frozen=True)
class DrillBit:
    id: str
    diameter_mm: float
    stock_count: int
    feed_mm_min: float
    plunge_mm_min: float
    spindle_rpm: int
    max_depth_mm: float
    tool_length_mm: float | None = None
    max_feed_mm_min: float | None = None
    max_plunge_mm_min: float | None = None
    operation: str = 'drill'
    stepover_mm: float | None = None

    def __post_init__(self):
        if not isinstance(self.id, str) or not self.id.strip():
            raise ValueError('bit id must be nonempty')
        for name in ('diameter_mm', 'feed_mm_min', 'plunge_mm_min', 'max_depth_mm'):
            _positive(name, getattr(self, name))
        if type(self.stock_count) is not int or self.stock_count < 0:
            raise ValueError('stock_count must be a nonnegative integer')
        if type(self.spindle_rpm) is not int or self.spindle_rpm <= 0:
            raise ValueError('spindle_rpm must be a positive integer')
        if self.tool_length_mm is not None:
            _positive('tool_length_mm', self.tool_length_mm)
            if self.max_depth_mm > self.tool_length_mm:
                raise ValueError('max_depth_mm exceeds tool_length_mm')
        for limit, setting in (('max_feed_mm_min', 'feed_mm_min'),
                               ('max_plunge_mm_min', 'plunge_mm_min')):
            value = getattr(self, limit)
            if value is None:
                object.__setattr__(self, limit, getattr(self, setting))
            else:
                _positive(limit, value)
                if getattr(self, setting) > value:
                    raise ValueError(f'{setting} exceeds {limit}')
        if self.operation not in ('drill', 'mill'):
            raise ValueError('operation must be drill or mill')
        if self.stepover_mm is not None:
            _positive('stepover_mm', self.stepover_mm)
            if self.operation != 'mill' or self.stepover_mm > self.diameter_mm:
                raise ValueError('stepover_mm requires milling and cannot exceed diameter')

        for name, parameter in (('diameter_mm', 'tool-dia'), ('feed_mm_min', 'feed'),
                                ('plunge_mm_min', 'plunge'), ('max_feed_mm_min', 'feed'),
                                ('max_plunge_mm_min', 'plunge')):
            value = getattr(self, name)
            if value is not None:
                validate_parameter(parameter, value)
        validate_parameter('rpm', self.spindle_rpm)
        _bounded('max_depth_mm', self.max_depth_mm, .01, 20)
        _bounded('stock_count', self.stock_count, 0, 1000000)
        if self.tool_length_mm is not None:
            _bounded('tool_length_mm', self.tool_length_mm, .01, 100)
        if self.stepover_mm is not None:
            _bounded('stepover_mm', self.stepover_mm, .001, 6)

    def snapshot(self):
        """Return a detached JSON-compatible profile snapshot."""
        return asdict(self)

    def diff(self, other):
        """Return changed fields as (stored, candidate) pairs."""
        if not isinstance(other, DrillBit) or self.id != other.id:
            raise ValueError('profiles must describe the same tool id')
        return {key: (value, getattr(other, key)) for key, value in self.snapshot().items()
                if value != getattr(other, key)}

    def with_overrides(self, **changes):
        """Validate a project snapshot without changing physical tool identity or limits."""
        if set(changes) - {'feed_mm_min', 'plunge_mm_min', 'spindle_rpm', 'stepover_mm'}:
            raise ValueError('project overrides cannot change tool identity or safety limits')
        return replace(self, **changes)


@dataclass(frozen=True)
class DrillSelection:
    nominal_diameter_mm: float
    bit: DrillBit


class MissingDrillTools(ValueError):
    def __init__(self, nominal_diameters_mm):
        self.nominal_diameters_mm = tuple(nominal_diameters_mm)
        super().__init__('No available drill bit for nominal diameter(s): '
                         + ', '.join(f'{d:g} mm' for d in self.nominal_diameters_mm))


@dataclass(frozen=True)
class DrillInventory:
    bits: tuple[DrillBit, ...]

    def __init__(self, bits):
        bits = tuple(bits)
        if any(not isinstance(bit, DrillBit) for bit in bits):
            raise ValueError('inventory must contain DrillBit entries')
        if len({bit.id for bit in bits}) != len(bits):
            raise ValueError('duplicate drill bit id')
        object.__setattr__(self, 'bits', bits)

    def save(self, path):
        """Write UTF-8 JSON; only valid profiles can be constructed."""
        Path(path).write_text(json.dumps({'bits': [asdict(bit) for bit in self.bits]},
                                         indent=2, allow_nan=False) + '\n', encoding='utf-8')

    @classmethod
    def load(cls, path):
        try:
            data = json.loads(Path(path).read_text(encoding='utf-8'))
            if not isinstance(data, dict) or set(data) != {'bits'} or not isinstance(data['bits'], list):
                raise ValueError('inventory JSON requires only a bits array')
            bits = []
            for entry in data['bits']:
                if not isinstance(entry, dict):
                    raise ValueError('bit profile must be an object')
                entry = dict(entry)
                if 'max_depth' in entry:
                    legacy_depth = entry.pop('max_depth')
                    if 'max_depth_mm' in entry and entry['max_depth_mm'] != legacy_depth:
                        raise ValueError('conflicting max_depth values')
                    entry.setdefault('max_depth_mm', legacy_depth)
                bits.append(DrillBit(**entry))
            return cls(bits)
        except (TypeError, KeyError, json.JSONDecodeError) as exc:
            raise ValueError('invalid drill inventory JSON') from exc


def plan_drilling(nominal_diameters_mm, inventory, board_thickness_mm, matching_tolerance_mm):
    """Return one selection per distinct nominal diameter, or reject the whole job.

    Tolerance is inclusive in mm; ties resolve by inventory order. Stock is
    availability, not consumed per hole (one bit may drill multiple holes).
    """
    _positive('board_thickness_mm', board_thickness_mm)
    if (isinstance(matching_tolerance_mm, bool) or
            not isinstance(matching_tolerance_mm, (int, float)) or
            not math.isfinite(matching_tolerance_mm) or matching_tolerance_mm < 0):
        raise ValueError('matching_tolerance_mm must be finite and nonnegative')
    validate_parameter('board-thickness', board_thickness_mm)
    validate_parameter('drill-tolerance', matching_tolerance_mm)
    if not isinstance(inventory, DrillInventory):
        raise ValueError('inventory must be a DrillInventory')
    selections, missing = [], []
    for nominal in sorted(set(nominal_diameters_mm)):
        _positive('nominal diameter', nominal)
        eligible = [bit for bit in inventory.bits if bit.operation == 'drill' and
                    bit.stock_count > 0 and
                    bit.max_depth_mm >= board_thickness_mm and
                    round(abs(bit.diameter_mm - nominal), 12) <= matching_tolerance_mm]
        if eligible:
            chosen = min(eligible, key=lambda bit: abs(bit.diameter_mm - nominal))
            selections.append(DrillSelection(nominal, chosen))
        else:
            missing.append(nominal)
    if missing:
        raise MissingDrillTools(missing)
    return tuple(selections)
