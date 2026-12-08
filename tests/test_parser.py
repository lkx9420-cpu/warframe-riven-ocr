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
