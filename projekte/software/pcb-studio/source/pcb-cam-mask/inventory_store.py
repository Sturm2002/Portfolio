"""Persistent inventory location; never overwrite malformed user data."""
from pathlib import Path
from tool_profiles import DrillInventory

DEFAULT_PATH=Path(__file__).resolve().parent/'profiles'/'inventory.json'
CONFIG_PATH=Path(__file__).resolve().parent/'profiles'/'inventory-location.json'


def inventory_path():
    import json
    if not CONFIG_PATH.exists():return DEFAULT_PATH
    data=json.loads(CONFIG_PATH.read_text(encoding='utf-8'))
    if set(data)!={'path'} or not isinstance(data['path'],str) or not data['path']:
        raise ValueError('Invalid inventory location configuration')
    return Path(data['path'])


def startup_inventory():
    path=inventory_path()
    if not path.exists():
        if path!=DEFAULT_PATH:
            raise FileNotFoundError(f'Configured inventory missing: {path}')
        path.parent.mkdir(parents=True,exist_ok=True)
        DrillInventory([]).save(path)
    return path,DrillInventory.load(path)


def set_inventory_path(path):
    import json
    path=Path(path).resolve()
    # Confirm target parses before changing the persistent location.
    DrillInventory.load(path)
    CONFIG_PATH.parent.mkdir(parents=True,exist_ok=True)
    CONFIG_PATH.write_text(json.dumps({'path':str(path)},indent=2)+'\n',encoding='utf-8')
    return path
