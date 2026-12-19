"""A clip folder for hosts that serve only text types (claude.ai artifacts serve no .mcap or .glb): episodes as
<name>.mcap.json ({"format": "nabla.clips.b64", "data": base64 of the MCAP file}) and scenes as glTF JSON with the
buffer embedded (<hash>.gltf.json, standard glTF). 33% larger than the binary files; the viewer reads both.

    python -m physical_analysis text DIR OUT
"""
import base64
import json
import shutil
from pathlib import Path

from physical_analysis.gltf import read_glb

B64 = "nabla.clips.b64"


def read_bytes(path):
    """The file's bytes; a .json episode wrapper is decoded back to its MCAP bytes."""
    data = Path(path).read_bytes()
    if str(path).endswith(".mcap.json"):
        doc = json.loads(data)
        if doc.get("format") != B64:
            raise ValueError(f"{path}: not a {B64} wrapper")
        return base64.b64decode(doc["data"])
    return data


def glb_to_gltf(glb):
    """glTF JSON (bytes) of a .glb, its binary chunk as a data URI."""
    js, bin_ = read_glb(glb)
    if bin_:
        js["buffers"] = [dict(byteLength=len(bin_), uri="data:application/octet-stream;base64," + base64.b64encode(bin_).decode())]
    return json.dumps(js, separators=(",", ":")).encode()


def to_text(src, dst):
    src, dst = Path(src), Path(dst)
    idx = json.loads((src / "index.json").read_text())
    done = {}
    for r in idx["recordings"]:
        s = r["scene"]
        if s.endswith(".glb"):
            if s not in done:
                out = s[:-4] + ".gltf.json"
                (dst / out).parent.mkdir(parents=True, exist_ok=True)
                (dst / out).write_bytes(glb_to_gltf((src / s).read_bytes()))
                done[s] = out
            r["scene"] = done[s]
        for e in r["episodes"]:
            f = e["file"]
            if f.endswith(".mcap"):
                out = f + ".json"
                (dst / out).parent.mkdir(parents=True, exist_ok=True)
                (dst / out).write_text(json.dumps(dict(format=B64, data=base64.b64encode((src / f).read_bytes()).decode())))
                e["file"] = out
                e["bytes"] = (dst / out).stat().st_size
            elif (src / f).exists() and src != dst:
                (dst / f).parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(src / f, dst / f)
    (dst / "index.json").write_text(json.dumps(idx, indent=1))
    return dst / "index.json"
