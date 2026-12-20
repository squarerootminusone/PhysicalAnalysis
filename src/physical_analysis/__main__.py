"""python -m physical_analysis COMMAND

  validate DIR              check a clip folder: index.json, scenes and every episode file (exit 1 on a problem)
  inspect FILE.mcap [...]   an episode's header and bytes per channel
  inspect DIR ID [...]      the same for episodes of a clip folder by id, as the viewer's copy-id button gives it
                            (e.g. nl10_noisy/ep2), with the index entry's label and meta
  legacy OLD NEW [ID ...]   convert the bench page's old replay folder (legacy.py)
  text DIR OUT              the folder in text types only, for hosts such as claude.ai artifacts (transport.py)
"""
import json
import sys
from collections import defaultdict
from pathlib import Path

SCHEMA_DIR = Path(__file__).parent / "schema"


def _schema_check(doc, name, where, problems):
    """Checks doc against schema/<name>.json (made from viewer/src/schema.ts) when jsonschema is installed."""
    try:
        import jsonschema
    except ImportError:
        return False
    sch = json.loads((SCHEMA_DIR / f"{name}.json").read_text())
    for e in sorted(jsonschema.Draft7Validator(sch).iter_errors(doc), key=lambda e: list(e.path)):
        problems.append(f"{where}: {'/'.join(map(str, e.path)) or '(top)'}: {e.message}")
    return True


def validate(root):
    from physical_analysis import gltf
    from physical_analysis.episode import read_episode
    root = Path(root)
    problems, notes = [], []
    p = root / "index.json"
    if not p.exists():
        return [f"{p}: missing (write it with Index.write())"], notes
    idx = json.loads(p.read_text())
    if not _schema_check(idx, "ClipIndex", "index.json", problems):
        notes.append("jsonschema is not installed: structure checked by hand only (pip install jsonschema)")
    if idx.get("format") != "nabla.clips.index":
        problems.append('index.json: format must be "nabla.clips.index"')
    scenes, ids, total = {}, set(), 0
    for r in idx.get("recordings", []):
        rid = r.get("id")
        if rid in ids:
            problems.append(f"recording {rid}: id used twice")
        ids.add(rid)
        sp = root / r.get("scene", "")
        if r.get("scene") not in scenes:
            if not sp.is_file():
                problems.append(f"recording {rid}: scene {r.get('scene')} missing")
                scenes[r.get("scene")] = None
            else:
                raw = sp.read_bytes()
                js = json.loads(raw) if sp.name.endswith(".json") else gltf.read_glb(raw)[0]
                ex = js["scenes"][0].get("extras", {}).get("nablaClips")
                if not ex:
                    problems.append(f"{r['scene']}: no scenes[0].extras.nablaClips (write it with gltf.Builder.glb(extras))")
                else:
                    _schema_check(ex, "SceneExtras", r["scene"], problems)
                    nodes = {n.get("extras", {}).get("body") for n in js["nodes"] if "body" in n.get("extras", {})}
                    if len(ex.get("bodies", [])) and not nodes:
                        problems.append(f"{r['scene']}: no node has extras.body: the viewer cannot pose anything")
                scenes[r["scene"]] = ex
        ex = scenes.get(r.get("scene"))
        fields = defaultdict(set)
        for e in r.get("episodes", []):
            f = root / e.get("file", "")
            if not f.is_file():
                problems.append(f"{e.get('id')}: file {e.get('file')} missing")
                continue
            total += f.stat().st_size
            for k, v in (e.get("meta") or {}).items():
                fields[k].add(type(v).__name__)
            try:
                ep = read_episode(f, kinematics=(ex or {}).get("kinematics"))
            except Exception as err:          # noqa: BLE001 (report every broken file, go on)
                problems.append(f"{e['id']}: cannot read {e['file']}: {err}")
                continue
            h = ep["header"]
            _schema_check(h, "ClipHeader", e["file"], problems)
            if ex and h["nbody"] != len(ex.get("bodies", [])):
                problems.append(f"{e['id']}: {h['nbody']} bodies per pose, the scene has {len(ex['bodies'])}: "
                                "poses must list every scene body in order")
            if h.get("poses") == "qpos" and not (ex or {}).get("kinematics"):
                problems.append(f"{e['id']}: qpos-mode episode but the scene has no kinematics (gltf.from_mujoco adds it)")
            if e.get("frames") is not None and e["frames"] != h["frames"]:
                problems.append(f"{e['id']}: index says {e['frames']} frames, the file {h['frames']}")
            if h.get("ncontacts") and ex is not None:
                n = len(ex.get("contactGeoms", []))
                bad = {int(g) for c in ep["contacts"] if c is not None for g in c["geoms"].ravel()
                       if g >= n or (g < 0 and str(int(g)) not in (ex.get("virtualGeoms") or {}))}
                if bad:
                    problems.append(f"{e['id']}: contact geom ids {sorted(bad)[:8]} not in the scene's contactGeoms "
                                    f"({n}) or virtualGeoms")
        mixed = [k for k, t in fields.items() if len(t - {"NoneType"}) > 1]
        if mixed:
            notes.append(f"recording {rid}: meta fields with mixed types (filters treat them as text): {mixed}")
    notes.append(f"{len(ids)} recordings, {sum(len(r.get('episodes', [])) for r in idx.get('recordings', []))} "
                 f"episodes, {total / 1e6:.1f} MB of episode files")
    return problems, notes


def resolve_ids(root, ids):
    """Episode ids (index.json's episodes[].id, what the viewer's copy-id button copies) -> (file, entry) pairs."""
    root = Path(root)
    idx = json.loads((root / "index.json").read_text())
    by_id = {e["id"]: e for r in idx.get("recordings", []) for e in r.get("episodes", [])}
    out = []
    for i in ids:
        e = by_id.get(i.strip())
        if e is None:
            near = [k for k in by_id if k.endswith("/" + i.strip().split("/")[-1])][:5]
            raise SystemExit(f"{i}: no such episode in {root / 'index.json'}" + (f" (maybe {', '.join(near)})" if near else ""))
        out.append((root / e["file"], e))
    return out


def inspect(paths):
    import io
    from mcap.reader import make_reader
    import zstandard
    from physical_analysis.transport import read_bytes
    z = zstandard.ZstdCompressor(level=3)
    for p in paths:
        size = defaultdict(int)
        with io.BytesIO(read_bytes(p)) as fh:
            r = make_reader(fh)
            header = next((json.loads(m.metadata["json"]) for m in r.iter_metadata() if m.name == "clip"), None)
            raw = defaultdict(bytearray)
            for _, ch, msg in r.iter_messages():
                raw[ch.topic] += msg.data
            att = {a.name: len(a.data) for a in r.iter_attachments()}
            if "/clip/glb" in raw:
                att["episode.glb (in /clip/glb)"] = len(raw["/clip/glb"])
        for k, v in raw.items():
            size[k] = len(z.compress(bytes(v)))
        print(f"{p}: {Path(p).stat().st_size / 1e3:.1f} kB, {header['frames']} frames of {header['dt']} s, "
              f"{header['nbody']} bodies, poses {header.get('poses', 'bodies')}, {header['ncontacts']} contacts "
              f"({(header.get('contacts') or {}).get('source')})")
        for k in sorted(size, key=lambda k: -size[k]):
            print(f"  {k:16s} {size[k] / 1e3:8.1f} kB compressed  ({len(raw[k]) / 1e3:.1f} kB raw)")
        for k, v in att.items():
            print(f"  attachment {k}: {v / 1e3:.1f} kB")
        print(f"  series: {', '.join(header.get('series', [])) or '-'}")


def main(argv=None):
    a = list(sys.argv[1:] if argv is None else argv)
    if not a or a[0] in ("-h", "--help"):
        print(__doc__)
        return 0
    cmd, rest = a[0], a[1:]
    if cmd == "validate" and len(rest) == 1:
        problems, notes = validate(rest[0])
        for n in notes:
            print("note:", n)
        for p in problems:
            print("PROBLEM:", p)
        print("ok" if not problems else f"{len(problems)} problem(s)")
        return 1 if problems else 0
    if cmd == "inspect" and len(rest) >= 2 and Path(rest[0]).is_dir():
        for f, e in resolve_ids(rest[0], rest[1:]):
            print(f"{e['id']}: {e.get('label', '')}")
            if e.get("meta"):
                print("  meta:", json.dumps(e["meta"]))
            inspect([f])
        return 0
    if cmd == "inspect" and rest:
        inspect(rest)
        return 0
    if cmd == "text" and len(rest) == 2:
        from physical_analysis.transport import to_text
        print(to_text(rest[0], rest[1]))
        return 0
    if cmd == "legacy" and len(rest) >= 2:
        from physical_analysis import legacy
        print(legacy.convert(rest[0], rest[1], recordings=rest[2:] or None))
        return 0
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main())
