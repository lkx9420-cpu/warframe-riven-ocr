import pytest

from backend.data_loader import STATS, STATS_BY_TAG, WEAPONS
from backend.grader import grade_card
from backend.models import GradeRequest, StatInput


@pytest.mark.parametrize("positives,negatives,pos_mult,neg_mult", [
    (2, 0, .99, None), (2, 1, 1.2375, .495), (3, 0, .75, None), (3, 1, .9375, .75),
])
def test_combination_and_rank_projection(positives, negatives, pos_mult, neg_mult):
    stats = [StatInput(tag="WeaponDamageAmountMod", positive=True, value=100)] * positives
    stats += [StatInput(tag="WeaponReloadSpeedMod", positive=False, value=-22)] * negatives
    result = grade_card(GradeRequest(category="rifle", rank=4, disposition=1.1, stats=stats))
    assert result.stats[0].mid == pytest.approx(165 * pos_mult * 1.1 * 5 / 9)
    assert result.stats[0].projected_max_val == pytest.approx(180)
    if negatives:
        assert result.stats[-1].mid == pytest.approx(50 * neg_mult * 1.1 * 5 / 9)


@pytest.mark.parametrize("delta,tier", [(8, "S+"), (5, "S"), (2, "A"), (-2, "B"),
                                      (-5.5, "C"), (-8, "D"), (-8.1, "F")])
def test_tier_boundaries(delta, tier):
    mid = 165 * 1.2 * .99
    stat = StatInput(tag="WeaponDamageAmountMod", value=mid * (1 + delta / 100), positive=True)
    result = grade_card(GradeRequest(category="rifle", rank=8, stats=[stat, stat]))
    assert result.stats[0].grade == tier


def test_negative_faction_conversion_and_positive_recoil():
    stats = [
        StatInput(tag="WeaponRecoilReductionMod", value=-90, positive=True),
        StatInput(tag="WeaponStunChanceMod", value=135, positive=True),
        StatInput(tag="WeaponFactionDamageGrineer", value=.76, positive=False),
    ]
    result = grade_card(GradeRequest(category="rifle", rank=8, stats=stats))
    recoil, _, faction = result.stats
    assert recoil.effective_val == 90
    assert faction.effective_val == pytest.approx(24)
    mid = 45 * 1.2 * .495
    assert faction.min_val == pytest.approx(1 - mid * 1.10 / 100)
    assert faction.max_val == pytest.approx(1 - mid * .90 / 100)
    assert faction.grade == "S+"
    assert not faction.out_of_range


def test_edited_incomplete_card_and_outlier():
    stat = StatInput(tag="WeaponDamageAmountMod", value=500, positive=True)
    result = grade_card(GradeRequest(category="rifle", rank=None, stats=[stat]))
    assert result.warnings and result.stats[0].grade is None
    result = grade_card(GradeRequest(category="rifle", rank=8, stats=[stat, stat]))
    assert result.stats[0].out_of_range and result.stats[0].warning


def test_export_units_and_companion_categories():
    assert set(STATS) == {"rifle", "shotgun", "pistol", "melee", "kitgun", "zaw", "archgun"}
    targets = [
        ("rifle", "WeaponDamageAmountMod", "percent", 165),
        ("rifle", "WeaponStunChanceMod", "percent", 90),
        ("rifle", "WeaponProcTimeMod", "percent", 100),
        ("rifle", "WeaponClipMaxMod", "percent", 50),
        ("rifle", "WeaponReloadSpeedMod", "percent", 50),
        ("rifle", "WeaponFactionDamageCorpus", "faction_multiplier", 45),
        ("shotgun", "WeaponPunctureDepthMod", "meters", 2.7),
        ("melee", "WeaponMeleeRangeIncMod", "meters", 1.9422),
        ("zaw", "ComboDurationMod", "seconds", 8.1),
        ("zaw", "WeaponMeleeComboInitialBonusMod", "flat", 24.5016),
        ("pistol", "WeaponCritChanceMod", "percent", 149.994),
    ]
    for category, tag, unit, base in targets:
        record = STATS_BY_TAG[category][tag]
        assert record["unit"] == unit
        assert record["base_r8"] == pytest.approx(base)
    weapons = {weapon.en: weapon for weapon in WEAPONS}
    assert weapons["Verglas"].zh == "冰凇"
    for name, category in [("Verglas", "rifle"), ("Sweeper", "shotgun"),
                           ("Catchmoon", "kitgun"), ("Balla", "zaw"), ("Imperator", "archgun")]:
        assert weapons[name].category == category


def test_updated_180_ips_base_akarius_2p1n():
    for cat in STATS:
        for tag in ("WeaponImpactDamageMod", "WeaponArmorPiercingDamageMod", "WeaponSlashDamageMod"):
            assert STATS_BY_TAG[cat][tag]["base_r8"] == pytest.approx(180.0)
    stats = [
        StatInput(tag="WeaponFireIterationsMod", value=163.6, positive=True),
        StatInput(tag="WeaponAmmoEfficiency", value=71.3, positive=True),
        StatInput(tag="WeaponImpactDamageMod", value=-96.4, positive=False),
    ]
    result = grade_card(GradeRequest(category="pistol", rank=8, disposition=1.20, stats=stats))
    assert all(not s.out_of_range for s in result.stats)
    impact = result.stats[2]
    assert (impact.min_val, impact.max_val) == (pytest.approx(96.228), pytest.approx(117.612))
    assert impact.delta_pct == pytest.approx(-9.839, abs=0.05)
