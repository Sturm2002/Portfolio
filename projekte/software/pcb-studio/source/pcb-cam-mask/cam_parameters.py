"""Application-level numeric envelopes, not machine-qualified cutting recipes.

Configure limits against the actual machine, stock, tooling and UV process before
use. A valid number does not certify collision clearance or physical safety.
"""
from dataclasses import dataclass
import math


@dataclass(frozen=True)
class Parameter:
    default: int | float | None
    minimum: int | float
    maximum: int | float
    integer: bool = False
    optional: bool = False


PARAMETERS = {
    'tool-dia': Parameter(.2, .05, 6),
    'safe-z': Parameter(2, .01, 25),
    'cut-z': Parameter(-.05, -3, -.001),
    'drill-z': Parameter(-1.8, -20, -.01),
    'feed': Parameter(100, 1, 1000),
    'plunge': Parameter(40, 1, 500),
    'rpm': Parameter(10000, 100, 30000, integer=True),
    'board-thickness': Parameter(1.6, .1, 10),
    'copper-thickness': Parameter(.035, .001, .5),
    'top-z-reference': Parameter(None, -20, 20, optional=True),
    'exposure-s': Parameter(15, .1, 600),
    'uv-power': Parameter(50, 0, 100, integer=True),
    'uv-pad-clearance': Parameter(0, 0, 2),
    'mask-margin': Parameter(2, 0, 20),
    'drill-tolerance': Parameter(0, 0, 1),
    'jog-step': Parameter(1, .001, 5),
    'jog-feed': Parameter(100, 1, 500),
}


def validate_parameter(key, value, limits=None):
    """Parse one value with inclusive limits; optional blank reference returns None."""
    spec = (PARAMETERS if limits is None else limits)[key]
    if spec.optional and (value is None or isinstance(value, str) and not value.strip()):
        return None
    try:
        if isinstance(value, bool):
            raise ValueError()
        number = float(value)
        if not math.isfinite(number) or not spec.minimum <= number <= spec.maximum:
            raise ValueError()
        if spec.integer:
            if not number.is_integer():
                raise ValueError()
            return int(number)
        return number
    except (ValueError, TypeError, OverflowError) as exc:
        raise ValueError(f'{key} must be finite and within [{spec.minimum}, {spec.maximum}]') from exc


def validate_generation(values, limits=None):
    """Validate supplied generation values and derived drilling depth.

    Pass machine-specific ``limits`` mapping to replace the illustrative envelope.
    Unknown keys are rejected; callers may submit the relevant subset of fields.
    """
    bounds = PARAMETERS if limits is None else limits
    unknown = set(values) - set(bounds)
    if unknown:
        raise ValueError(f'unknown parameters: {sorted(unknown)}')
    result = {key: validate_parameter(key, value, bounds) for key, value in values.items()}
    if result.get('top-z-reference') is not None and 'board-thickness' in result:
        validate_parameter('drill-z', result['top-z-reference'] - result['board-thickness'], bounds)
    if 'cut-z' in result and 'drill-z' in result and result['cut-z'] < result['drill-z']:
        raise ValueError('cut-z cannot be deeper than drill-z')
    return result
