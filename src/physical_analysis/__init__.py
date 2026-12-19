"""Physical Analysis, the Python side: recordings of simulated episodes (clip folders) for the viewer in
viewer/ (docs/format.md).

A clip folder holds index.json (the recordings and their episodes' fields), scenes/<hash>.glb (glTF, shared) and one
MCAP file per episode (body poses, contacts with forces, scalar series, events). Write one with Index /
Recording.writer / EpisodeWriter; contacts come from sources.from_mujoco or sources.from_table (NablaEngine's
contact_table). Check a folder with `python -m physical_analysis validate DIR`. Needs the packages mcap and zstandard
(pip install "physical-analysis @ git+https://github.com/squarerootminusone/physical-analysis"); importing this module needs neither MuJoCo nor JAX.
"""
from physical_analysis.episode import Contacts, EpisodeWriter, read_episode
from physical_analysis.gltf import Builder, from_mujoco as scene_from_mujoco
from physical_analysis.index import Index

__all__ = ["Builder", "Contacts", "EpisodeWriter", "Index", "read_episode", "scene_from_mujoco"]
