"""Build the offline Riven dictionaries from Public Export Plus."""

import argparse
import json
import re
from decimal import Decimal
from pathlib import Path
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / "scripts" / "raw_cache"
EXPORT = "https://browse.wf/warframe-public-export-plus/"
FILES = ("ExportUpgrades.json", "ExportWeapons.json", "dict.zh.json", "dict.en.json")
MODS = {
    "rifle": "LotusRifle",
    "shotgun": "LotusShotgun",
    "pistol": "LotusPistol",
    "melee": "PlayerMeleeWeapon",
    "kitgun": "LotusModularPistol",
    "zaw": "LotusModularMelee",
    "archgun": "LotusArchgun",
}
UNITS = {
    "WeaponPunctureDepthMod": "meters",
    "WeaponMeleeRangeIncMod": "meters",
    "ComboDurationMod": "seconds",
    "WeaponMeleeComboInitialBonusMod": "flat",
}
FACTIONS = {
    "Corpus": ("科普斯", "Corpus"),
    "Grineer": ("克隆尼", "Grineer"),
    "Infested": ("感染者", "Infested"),
    "Orokin": ("奥罗金", "Orokin"),
    "Techrot": ("科腐者", "Techrot"),
    "Scaldra": ("炽蛇军", "Scaldra"),
}
LIVE_UPGRADES_ZH = CACHE / "live_ExportUpgrades_zh.json"
LIVE_STAT_META = {
    "WeaponStatusDamage": ("异常状态伤害", "Status Damage", "percent", ("异常伤害", "状态伤害"), True, False),
    "WeaponWeakpointDamage": ("弱点伤害", "Weak Point Damage", "percent", ("弱点伤",), True, False),
    "WeaponWeakpointCriticalChance": ("弱点暴击几率", "Weak Point Critical Chance", "percent", ("弱点暴率",), True, False),
    "WeaponAmmoEfficiency": ("弹药效率", "Ammo Efficiency", "percent", (), True, False),
    "WeaponMagazineReloadHolstered": (
        "收起武器时弹匣每秒自动装填",
        "Magazine Reloaded/s when Holstered",
        "percent",
        ("收起时每秒装填弹匣", "收起时每秒自动装填", "收起时每秒装填"),
        True,
        False,
    ),
    "WeaponGasDamageMod": ("毒气伤害", "Gas", "percent", ("毒气",), True, False),
    "WeaponCorrosiveDamageMod": ("腐蚀伤害", "Corrosive", "percent", ("腐蚀",), True, False),
    "WeaponViralDamageMod": ("病毒伤害", "Viral", "percent", ("病毒",), True, False),
    "WeaponRadiationDamageMod": ("辐射伤害", "Radiation", "percent", ("辐射",), True, False),
    "WeaponBlastDamageMod": ("爆炸伤害", "Blast", "percent", ("爆炸",), True, False),
    "WeaponMagneticDamageMod": ("磁力伤害", "Magnetic", "percent", ("磁力",), True, False),
    "WeaponMeleeHeavyAttackDamageMod": (
        "在重击时的近战伤害",
        "Melee Damage on Heavy Attack",
        "percent",
        ("重击近战伤害", "重击伤害"),
        True,
        False,
    ),
    "WeaponMeleeHeavyAttackChargeMod": ("重击准备速度", "Heavy Attack Wind Up Speed", "percent", ("重击蓄力速度",), True, False),
    "WeaponMeleeParryAngleMod": ("招架角度", "Parry Angle", "flat", ("格挡角度",), True, False),
    "WeaponMeleeSlamDamageMod": ("震地攻击伤害", "Slam Attack Damage", "percent", ("震地伤害",), True, False),
    "WeaponZoomFovMod": ("变焦", "Zoom", "percent", (), True, True),
}
ALIASES = {
    "WeaponAmmoMaxMod": ("最大弹药", "最大弹药量"),
    "WeaponRecoilReductionMod": ("后坐力",),
    "WeaponImpactDamageMod": ("冲击",),
    "WeaponArmorPiercingDamageMod": ("穿刺",),
    "WeaponSlashDamageMod": ("切割",),
    "WeaponFireDamageMod": ("火焰",),
    "WeaponFreezeDamageMod": ("冰冻",),
    "WeaponElectricityDamageMod": ("电击",),
    "WeaponToxinDamageMod": ("毒素",),
    "WeaponMeleeFinisherDamageMod": ("终结伤害",),
    "WeaponMeleeComboBonusOnHitMod": ("额外连击几率",),
    "SlideAttackCritChanceMod": ("滑行攻击时有几率造成暴击", "滑行攻击暴击几率"),
}
RIFLE_PANEL_BASES = {
    "WeaponDamageAmountMod": 165,
    "WeaponProcTimeMod": 100,
    "WeaponClipMaxMod": 50,
    "WeaponReloadSpeedMod": 50,
}


def label(value):
    return re.sub(r"<[^>]+>|\|[^|]+\|%?|^[%s秒米]\s*|[（(].*$", "", value).strip()


def build_stat(category, entry, zh, en):
    tag = entry["tag"]
    upgrade = entry["upgradeValues"][0]
    loc = upgrade["locTag"]
    raw = Decimal(str(upgrade["value"]))
    name_zh, name_en = label(zh[loc]), label(en[loc])
    aliases = list(ALIASES.get(tag, ()))
    if "FactionDamage" in tag:
        unit = "faction_multiplier"
        translated, faction = FACTIONS[tag.split("FactionDamage")[1]]
        aliases.extend((name_zh, f"对{faction}的伤害", f"对{translated}伤害"))
        name_zh = f"对{translated}的伤害"
    else:
        unit = UNITS.get(tag, "percent")
        if unit == "percent" and "%" not in en[loc]:
            raise ValueError(f"Unclassified unit: {tag} ({en[loc]})")
    # Randomized upgrade magnitudes use a 10× native scale before display conversion.
    # Percentage and faction magnitudes then convert from ratios to percentage points.
    base = abs(raw) * 9 * (10 if tag in UNITS else 1000)
    if category == "rifle" and tag in RIFLE_PANEL_BASES:
        base = RIFLE_PANEL_BASES[tag]
    return {
        "tag": tag, "zh": name_zh, "en": name_en, "aliases": aliases,
        "unit": unit, "base_r8": float(base), "loc_tag": loc, "export_value": float(raw),
        "invert_sign": tag == "WeaponRecoilReductionMod",
        "can_be_buff": entry["canBeBuff"], "can_be_curse": entry["canBeCurse"],
    }


def build_weapons(mods, weapons, zh, en):
    compatible = {}
    for category, mod in mods.items():
        for item in mod["compatibleItems"]:
            if item in compatible:
                raise ValueError(f"Ambiguous Riven category: {item}")
            compatible[item] = category

    # Parent weapon IDs preserve Riven families for variants and sentinel weapons.
    families = {}
    for item, weapon in weapons.items():
        parent = item
        seen = set()
        while parent in weapons and parent not in compatible and parent not in seen:
            seen.add(parent)
            parent = weapons[parent].get("parentName")
        if parent not in compatible:
            continue
        family = weapons.get(parent)
        if family is None:
            family = weapon
        family_name = family["name"]
        name = weapon["name"]
        english = en[family_name]
        chinese = zh.get(family_name, english)
        key = (compatible[parent], english, chinese)
        families.setdefault(key, set()).update((en[name], zh.get(name, en[name])))

    # Update 44+ new weapons from live ExportWeapons not yet in Sep 2026 ExportUpgrades compatibleItems.
    EXTRA_WEAPONS = (
        ("寒怨刺", "Aksondol", "pistol"),
        ("霜冥差", "Nunchasa", "rifle"),
        ("达博姆", "Dabormu", "melee"),
        ("阴晴", "Rain & Shine", "melee"),
        ("万噩", "Vondar", "shotgun"),
    )
    existing_en = {english for _, english, _ in families}
    for extra_zh, extra_en, extra_cat in EXTRA_WEAPONS:
        if extra_en not in existing_en:
            families[(extra_cat, extra_en, extra_zh)] = set()

    return [
        {"zh": chinese, "en": english, "category": category,
         "aliases": sorted(aliases - {english, chinese})}
        for (category, english, chinese), aliases in sorted(families.items())
    ]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fetch", action="store_true", help="Refresh the four cached exports")
    args = parser.parse_args()
    if args.fetch:
        CACHE.mkdir(parents=True, exist_ok=True)
        downloads = {}
        for name in FILES:
            with urlopen(EXPORT + name, timeout=60) as response:
                downloads[name] = response.read()
            json.loads(downloads[name])
        for name, content in downloads.items():
            (CACHE / name).write_bytes(content)
    upgrades, weapons, zh, en = [
        json.loads((CACHE / name).read_text(encoding="utf-8-sig")) for name in FILES
    ]
    mods = {
        category: upgrades[f"/Lotus/Upgrades/Mods/Randomized/{prefix}RandomModRare"]
        for category, prefix in MODS.items()
    }
    stats = {
        category: [build_stat(category, entry, zh, en) for entry in mod["upgradeEntries"]]
        for category, mod in mods.items()
    }
    if LIVE_UPGRADES_ZH.exists():
        live_raw = json.loads(LIVE_UPGRADES_ZH.read_text(encoding="utf-8-sig"), strict=False)
        live_by_unique = {item.get("uniqueName"): item for item in live_raw.get("ExportUpgrades", [])}
        for category, prefix in MODS.items():
            live_mod = live_by_unique.get(f"/Lotus/Upgrades/Mods/Randomized/{prefix}RandomModRare")
            if not live_mod:
                continue
            existing_by_tag = {s["tag"]: s for s in stats[category]}
            for entry in live_mod.get("upgradeEntries", []):
                tag = entry["tag"]
                raw = Decimal(str(entry["upgradeValues"][0]["value"]))
                loc = entry["upgradeValues"][0].get("locTag", "")
                if tag in existing_by_tag:
                    cur = existing_by_tag[tag]
                    if abs(float(raw) - cur["export_value"]) > 1e-6:
                        base = abs(raw) * 9 * (10 if tag in UNITS else 1000)
                        cur["export_value"] = float(raw)
                        cur["base_r8"] = float(round(base, 4))
                    continue
                if "FactionDamage" in tag:
                    translated, faction = FACTIONS[tag.split("FactionDamage")[1]]
                    name_zh = f"对{translated}的伤害"
                    name_en = f"Damage to {faction}"
                    unit = "faction_multiplier"
                    aliases = [f"对{faction}的伤害", f"对{translated}伤害"]
                    can_be_buff, can_be_curse = True, True
                elif tag in LIVE_STAT_META:
                    name_zh, name_en, unit, aliases_t, can_be_buff, can_be_curse = LIVE_STAT_META[tag]
                    aliases = list(aliases_t)
                else:
                    raise ValueError(f"Unmapped live Update 44 stat tag: {tag} ({loc})")
                base = abs(raw) * 9 * (10 if tag in UNITS else 1000)
                record = {
                    "tag": tag, "zh": name_zh, "en": name_en, "aliases": aliases,
                    "unit": unit, "base_r8": float(round(base, 4)), "loc_tag": loc, "export_value": float(raw),
                    "invert_sign": tag == "WeaponRecoilReductionMod",
                    "can_be_buff": can_be_buff, "can_be_curse": can_be_curse,
                }
                stats[category].append(record)
                existing_by_tag[tag] = record
    weapon_records = build_weapons(mods, weapons, zh, en)
    for out_dir in (ROOT / "data", ROOT / "web" / "data"):
        out_dir.mkdir(parents=True, exist_ok=True)
        for name, records in (("riven_stats.json", stats), ("weapons.json", weapon_records)):
            (out_dir / name).write_text(json.dumps(records, ensure_ascii=False, indent=2) + "\n",
                                        encoding="utf-8")
    print(f"Generated {sum(map(len, stats.values()))} stat entries and {len(weapon_records)} weapon families.")


if __name__ == "__main__":
    main()
