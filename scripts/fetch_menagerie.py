"""Download the robot models SYNERGIA uses from MuJoCo Menagerie (Google DeepMind) into
third_party/menagerie, at a pinned commit. Only the needed folders are fetched (sparse checkout).

    python scripts/fetch_menagerie.py
"""
import subprocess
import sys
from pathlib import Path

REPO = "https://github.com/google-deepmind/mujoco_menagerie.git"
COMMIT = "526cc497b73413ecd990200b926be9357c6e6b26"       # verified 6 Dec 2026
FOLDERS = ["stanford_tidybot", "trossen_vx300s", "franka_emika_panda", "kinova_gen3",
           "universal_robots_ur5e", "universal_robots_ur10e", "robotiq_2f85"]
DEST = Path(__file__).resolve().parents[1] / "third_party" / "menagerie"


def git(*args, cwd=DEST):
    subprocess.run(["git", *args], cwd=cwd, check=True)


def main() -> int:
    if not (DEST / ".git").exists():
        DEST.parent.mkdir(parents=True, exist_ok=True)
        git("clone", "--filter=blob:none", "--no-checkout", REPO, str(DEST), cwd=DEST.parent)
    git("sparse-checkout", "set", *FOLDERS)
    git("checkout", "--quiet", COMMIT)
    missing = [f for f in FOLDERS if not (DEST / f).exists()]
    if missing:
        print("missing after checkout:", missing)
        return 1
    print(f"Menagerie ready at {DEST} ({COMMIT[:8]}): {', '.join(FOLDERS)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
