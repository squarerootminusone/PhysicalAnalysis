"""index.json of a clip folder (schema.ts ClipIndex): recordings, each with its scene and its episodes' fields.

    idx = Index("site/clips")
    scene = idx.add_scene(builder.glb(extras))              # scenes/<hash>.glb, shared by recordings
    rec = idx.recording("h10_def", "Ours, 10 h default", scene=scene, group="Policy", desc="...")
    w = rec.writer("ep0", dt=0.04, meta=dict(tool="brush", goals=6), label="6 goals: brush", ok=True)
    ... w.frame(...) ...; w.close(); idx.write()
The viewer filters on the episodes' meta without opening their files, so put every field a filter or caption
needs into meta.
"""
import hashlib
import json
from pathlib import Path

from physical_analysis.episode import EpisodeWriter, _clean

INDEX_FORMAT = "nabla.clips.index"


class Recording:
    def __init__(self, idx, id, label, scene, group=None, desc=None, desc_by=None, **extra):
        self.idx, self.entry = idx, dict(id=id, label=label, scene=scene, episodes=[], **extra)
        if group is not None:
            self.entry["group"] = group
        if desc is not None:
            self.entry["desc"] = desc
        if desc_by is not None:
            self.entry["descBy"] = desc_by

    def writer(self, name, *, label=None, ok=None, tag=None, meta=None, **kw):
        """An EpisodeWriter for <recording id>/<name>.mcap whose close() also enters the episode in the index."""
        path = self.idx.root / self.entry["id"] / f"{name}.mcap"
        w = EpisodeWriter(path, scene=self.entry["scene"], meta=meta, **kw)
        close = w.close

        def close_and_enter():
            st = close()
            self.add(name, f"{self.entry['id']}/{name}.mcap", bytes=st["bytes"], frames=st["frames"], dt=w.dt,
                     label=label, ok=ok, tag=tag, meta=meta)
            return st
        w.close = close_and_enter
        return w

    def add(self, name, file, *, label=None, ok=None, tag=None, meta=None, **extra):
        e = dict(id=f"{self.entry['id']}/{name}", file=file, meta=_clean(dict(meta or {})), **extra)
        for k, v in (("label", label), ("ok", ok), ("tag", tag)):
            if v is not None:
                e[k] = v
        self.entry["episodes"].append(e)
        return e


class Index:
    def __init__(self, root):
        self.root = Path(root)
        self.recordings = []

    def add_scene(self, glb):
        """Writes scenes/<content hash>.glb (once) and returns its path relative to the index."""
        h = hashlib.sha256(glb).hexdigest()[:12]
        p = self.root / "scenes" / f"{h}.glb"
        if not p.exists():
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(glb)
        return f"scenes/{h}.glb"

    def recording(self, id, label, *, scene, **kw):
        r = Recording(self, id, label, scene, **kw)
        self.recordings.append(r)
        return r

    def write(self):
        doc = dict(format=INDEX_FORMAT, version=1, recordings=[r.entry for r in self.recordings])
        self.root.mkdir(parents=True, exist_ok=True)
        (self.root / "index.json").write_text(json.dumps(_clean(doc), indent=1, allow_nan=False))
        return self.root / "index.json"
