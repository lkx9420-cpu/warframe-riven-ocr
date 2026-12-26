import pytest

from backend.models import OCRLine
from backend.parser import match_weapon, parse_card, parse_stat, stat_names


@pytest.mark.parametrize("text,category,tag,value,positive", [
    ("θ＋２０３．６％伤害", "rifle", "WeaponDamageAmountMod", 203.6, True),
    ("×1.51对科普斯的伤害", "rifle", "WeaponFactionDamageCorpus", 1.51, True),
    ("×0.78 对克隆尼的伤害", "rifle", "WeaponFactionDamageGrineer", .78, False),
    ("+2.4穿透", "rifle", "WeaponPunctureDepthMod", 2.4, True),
    ("+5.6秒 连击持续时间", "zaw", "ComboDurationMod", 5.6, True),
    ("+1.8米 攻击范围", "melee", "WeaponMeleeRangeIncMod", 1.8, True),
    ("+92%♨火焰伤害", "rifle", "WeaponFireDamageMod", 92, True),
    ("−38%后坐力", "rifle", "WeaponRecoilReductionMod", -38, True),
    ("+38%武器后坐力", "rifle", "WeaponRecoilReductionMod", 38, False),
])
def test_stat_formats(text, category, tag, value, positive):
    stat = parse_stat(text, stat_names(category))
    assert (stat.tag, stat.value, stat.positive) == (tag, value, positive)


@pytest.mark.parametrize("title", ["冰凇扩容", "冰淞扩容", "冰松扩容", "Verglas Prime Damage"])
def test_weapon_prefixes(title):
    weapon, confidence, _ = match_weapon(title)
    assert weapon.zh == "冰凇"
    assert weapon.category == "rifle"
    assert confidence >= 0.9


def line(text, x, y):
    return OCRLine(text=text, box=[(x, y), (x+30, y), (x+30, y+10), (x, y+10)], confidence=.99)


@pytest.mark.parametrize("counter,rerolls", [("O19", 19), ("O31", 31), ("96G", 96)])
def test_title_rows_and_footer(counter, rerolls):
    result = parse_card([
        line(counter, 70, 169), line("段位9", 14, 168), line("18V", 78, 14),
        line("幅", 38, 109), line("冰淞拆解-顽疾·增", 18, 96), line("+169.2%伤害", 24, 125),
    ], 115, 200)
    assert (result["riven_name"], result["capacity"], result["mr"], result["rerolls"]) == (
        "冰凇 拆解-顽疾·增幅", 18, 9, rerolls,
    )
    assert len(result["stats"]) == 1


@pytest.mark.parametrize("title,expected_zh,expected_cat", [
    ("天刀增幅-雷霆锋利", "天薙刀", "melee"),
    ("天推刀增幅-雷霆锋利", "天薙刀", "melee"),
    ("菲德增幅-裂隙", "菲德菈", "archgun"),
    ("破损杖增幅", "破损珽杖", "melee"),
    ("双子蛇多重", "双子蝰蛇", "pistol"),
    ("横重炮多重", "横痃重炮", "shotgun"),
])
def test_oov_weapon_matching(title, expected_zh, expected_cat):
    weapon, confidence, _ = match_weapon(title)
    assert weapon is not None
    assert (weapon.zh, weapon.category) == (expected_zh, expected_cat)
    assert confidence >= 0.9


def test_amanata_full_parse_and_melee_fallback():
    result = parse_card([
        line("18V", 85, 14),
        line("天刀增幅-雷霆·", 18, 86),
        line("锋利", 42, 98),
        line("+101.2% + 电击伤害", 20, 114),
        line("+191.8% (切割伤害", 20, 126),
        line("+190.4% 近战伤害", 20, 138),
        line("6 -115.6% 滑行攻击暴击", 20, 150),
        line("几率", 42, 160),
        line("段位14", 14, 174),
        line("O36", 76, 174),
    ], 115, 200)
    assert (result["weapon_zh"], result["weapon_en"], result["category"]) == ("天薙刀", "Amanata", "melee")
    assert [(s.tag, s.value, s.positive) for s in result["stats"]] == [
        ("WeaponElectricityDamageMod", 101.2, True),
        ("WeaponSlashDamageMod", 191.8, True),
        ("WeaponMeleeDamageMod", 190.4, True),
        ("SlideAttackCritChanceMod", -115.6, False),
    ]
    # Even for an unknown future weapon, melee-exclusive stats infer category="melee".
    fallback = parse_card([
        line("18V", 85, 14),
        line("未知新武器 增幅", 18, 86),
        line("+190.4% 近战伤害", 20, 120),
        line("+101.2% 电击伤害", 20, 134),
        line("段位14", 14, 174),
    ], 115, 200)
    assert fallback["weapon"] is None and fallback["category"] == "melee"
