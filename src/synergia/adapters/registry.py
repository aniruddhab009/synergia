"""Maps a robot profile's `adapter` field to an adapter class. New robots register here."""
from __future__ import annotations

from synergia.catalogue import Catalogue
from synergia.scene import Scene


def make_adapter(robot_name: str, scene: Scene, cat: Catalogue):
    profile = cat.robot_profiles[scene.robots[robot_name].profile]
    if profile.adapter == "carrier":
        from .carrier import CarrierAdapter
        return CarrierAdapter(robot_name, profile, scene, cat)
    if profile.adapter == "mobile_manipulator":
        from .mobile_manip import MobileManipulatorAdapter
        return MobileManipulatorAdapter(robot_name, profile, scene, cat)
    raise KeyError(f"no adapter registered for {profile.adapter!r}")
