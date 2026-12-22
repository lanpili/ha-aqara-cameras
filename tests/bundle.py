"""Check the exact receiver bundle produced by the image build."""

import json
import sys
import tarfile
from pathlib import Path

app = Path(__file__).resolve().parent.parent / "aqara_cameras"
core = "custom_components/aqara_cameras/"
files = {
    core + name: app / "native" / core / name
    for name in (
        "__init__.py",
        "camera.py",
        "ingress.py",
        "manifest.json",
    )
}
files["www/aqara_cameras/talkback.js"] = app / "voice" / "native.js"
manifest = json.loads(files[core + "manifest.json"].read_bytes())
assert 'version: "' + manifest["version"] + '"' in (app / "config.yaml").read_text()
with tarfile.open(sys.argv[1], "r:gz") as pack:
    assert sorted(pack.getnames()) == sorted(files), pack.getnames()
    for member in pack:
        assert (
            member.isfile()
            and pack.extractfile(member).read() == files[member.name].read_bytes()
        )
print(
    "PASS: matching HA Core receiver, dependency manifest and shared dashboard client"
)
