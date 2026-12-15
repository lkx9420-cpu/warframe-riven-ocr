from pathlib import Path

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient

from backend.app import app
from backend.card_detector import detect_card
from backend.vision_features import count_rank_dots

FIXTURES = Path(__file__).parent / "fixtures"
client = TestClient(app)


@pytest.mark.parametrize("filename,title,rerolls,expected", [
    ("verglas_card1.jpg", "冰凇 拆解-顽疾·增幅", 19, [
        ("对科普斯的伤害", 1.51, True), ("触发时间", 102.7, True),
        ("伤害", 169.2, True), ("触发几率", -73.4, False),
    ]),
    ("verglas_card2.jpg", "冰凇 扩容-恶意·顽疾", 31, [
        ("触发几率", 94.8, True), ("弹匣容量", 53.9, True),
        ("触发时间", 103.9, True), ("装填速度", -42.1, False),
    ]),
    ("verglas_card3.jpg", "冰凇 增幅-拆解·熔岩", 96, [
        ("伤害", 203.6, True), ("对科普斯的伤害", 1.51, True),
        ("火焰伤害", 92, True), ("触发几率", -83.5, False),
    ]),
])
def test_recognize_real_cards(filename, title, rerolls, expected):
    path = FIXTURES / filename
    result = client.post("/api/recognize", files={"file": (filename, path.read_bytes(), "image/jpeg")})
    assert result.status_code == 200, result.text
    card = result.json()
    assert card["riven_name"] == title
    assert (card["weapon_zh"], card["weapon_en"], card["category"]) == ("冰凇", "Verglas", "rifle")
    assert (card["polarity"], card["capacity"], card["rank"], card["mr"], card["rerolls"]) == (
        "vazarin", 18, 8, 9, rerolls,
    )
    assert count_rank_dots(detect_card(cv2.imread(str(path)))) == 8
    assert card["disposition"] == 1.2
    assert len(card["raw_ocr"]) >= 8
    assert [(s["name"], s["value"], s["positive"]) for s in card["stats"]] == expected
    assert all(s["out_of_range"] is False and s["grade"] for s in card["stats"])
    if filename == "verglas_card3.jpg":
        assert card["stats"][0]["grade"] == "S+"
        assert card["stats"][0]["max_val"] == pytest.approx(204.1875)


def test_metadata_grade_and_static_routes():
    root = client.get("/")
    assert root.status_code == 200 and "紫卡鉴定台" in root.text
    for path in ("app.js", "style.css"):
        assert client.get("/static/" + path).status_code == 200
    response = client.get("/api/metadata")
    assert response.status_code == 200
    meta = response.json()
    assert len(meta["categories"]) == 7 and len(meta["weapons"]) >= 400
    assert meta["default_disposition"] == 1.2
    response = client.post("/api/grade", json={"category": "rifle", "rank": 7, "stats": [
        {"tag": "WeaponDamageAmountMod", "value": 155, "positive": True},
        {"tag": "WeaponStunChanceMod", "value": 85, "positive": True},
    ]})
    assert response.status_code == 200
    assert response.json()["stats"][0]["projected_max_val"] == pytest.approx(174.375)


def test_invalid_image():
    assert client.post("/api/recognize", files={"file": ("broken.jpg", b"not an image")}).status_code == 422


def test_recognize_card_in_larger_screenshot():
    crop = cv2.imread(str(FIXTURES / "verglas_card3.jpg"))
    frame = np.full((960, 1600, 3), (30, 22, 23), dtype=np.uint8)
    height, width = crop.shape[:2]
    frame[130:130+height, 850:850+width] = crop
    png = cv2.imencode(".png", frame)[1].tobytes()
    response = client.post("/api/recognize", files={"file": ("screenshot.png", png, "image/png")})
    assert response.status_code == 200
    card = response.json()
    assert (card["weapon_zh"], card["polarity"], card["rank"], card["rerolls"]) == ("冰凇", "vazarin", 8, 96)
    assert len(card["stats"]) == 4 and all(not stat["out_of_range"] for stat in card["stats"])


def test_recognize_spliced_riven_card():
    path = FIXTURES / "verglas_card4_spliced.jpg"
    response = client.post("/api/recognize", files={"file": (path.name, path.read_bytes(), "image/jpeg")})
    assert response.status_code == 200, response.text
    card = response.json()
    assert (card["weapon_zh"], card["weapon_en"], card["category"]) == ("冰凇", "Verglas", "rifle")
    assert (card["polarity"], card["rank"], card["mr"], card["rerolls"]) == ("vazarin", 8, 9, 96)
    assert len(card["stats"]) == 4
    s0, s1, s2, s3 = card["stats"]
    assert (s0["tag"], s0["name"], s0["value"], s0["positive"], s0["grade"]) == (
        "WeaponStatusDamage", "异常状态伤害", 111.1, True, "S+",
    )
    assert (s0["min_val"], s0["mid"], s0["max_val"]) == (
        pytest.approx(91.125), pytest.approx(101.25), pytest.approx(111.375),
    )
    assert (s1["name"], s1["value"], s1["positive"]) == ("对科普斯的伤害", 1.51, True)
    assert (s2["name"], s2["value"], s2["positive"]) == ("火焰伤害", 92, True)
    assert s3["placeholder"] is True and s3["positive"] is False
    assert all(not stat["out_of_range"] for stat in card["stats"])


def test_recognize_boar_spliced_positive_placeholder():
    path = FIXTURES / "boar_card5_spliced.jpg"
    response = client.post("/api/recognize", files={"file": (path.name, path.read_bytes(), "image/jpeg")})
    assert response.status_code == 200, response.text
    card = response.json()
    assert (card["weapon_zh"], card["weapon_en"], card["category"]) == ("野猪", "Boar", "shotgun")
    assert (card["polarity"], card["rank"], card["mr"], card["rerolls"]) == ("naramon", 8, 12, 45)
    assert not card["warnings"]
    assert len(card["stats"]) == 4
    s0, s1, s2, s3 = card["stats"]
    assert (s0["tag"], s0["value"], s0["positive"]) == ("WeaponGasDamageMod", 101.9, True)
    assert (s1["tag"], s1["value"], s1["positive"]) == ("WeaponCritChanceMod", 108.0, True)
    assert (s2["tag"], s2["placeholder"], s2["positive"]) == ("__pending_buff__", True, True)
    assert (s3["tag"], s3["value"], s3["positive"]) == ("WeaponFireIterationsMod", -103.9, False)
    assert all(not stat["out_of_range"] for stat in card["stats"])
