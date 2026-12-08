import json
from pathlib import Path

from .models import DEFAULT_DISPOSITION, Weapon

ROOT = Path(__file__).resolve().parents[1]
CATEGORY_NAMES = {
    "rifle": "步枪", "shotgun": "霰弹枪", "pistol": "手枪", "melee": "近战",
    "kitgun": "组合枪", "zaw": "组合近战", "archgun": "Archwing 枪械",
}


def load(name):
    return json.loads((ROOT / "data" / name).read_text(encoding="utf-8"))


STATS = load("riven_stats.json")
STATS_BY_TAG = {category: {stat["tag"]: stat for stat in stats} for category, stats in STATS.items()}
WEAPONS = [Weapon.model_validate(item) for item in load("weapons.json")]


def metadata():
    return {
        "categories": CATEGORY_NAMES,
        "stats": STATS,
        "weapons": WEAPONS,
        "default_disposition": DEFAULT_DISPOSITION,
    }
