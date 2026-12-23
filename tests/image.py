"""Resolve the exact Supervisor image reference, without loading user data."""
from pathlib import Path
import re
import yaml

app = Path(__file__).resolve().parents[1] / 'aqara_cameras'
config = yaml.safe_load((app / 'config.yaml').read_text())
assert config['slug'] == 'aqara_cameras' and config['arch'] == ['amd64']
assert config.get('image') == 'ghcr.io/lanpili/ha-aqara-cameras', 'Expected prebuilt GHCR image'
assert re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', config['version'])
print(f"{config['image']}:{config['version']}")
