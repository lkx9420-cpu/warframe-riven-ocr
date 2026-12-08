from io import BytesIO

import cv2
import numpy as np
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from PIL import Image, ImageOps, UnidentifiedImageError
from starlette.concurrency import run_in_threadpool

from .card_detector import detect_card
from .data_loader import ROOT, metadata
from .grader import grade_card
from .models import DEFAULT_DISPOSITION, GradeRequest, GradeResult, Recognition
from .ocr_engine import read_card
from .parser import CAPACITY, normalize, parse_card
from .vision_features import count_rank_dots, detect_polarity, resolve_rank

app = FastAPI(title="Warframe 紫卡数值识别")
frontend = ROOT / "frontend"


@app.get("/")
def index():
    return FileResponse(frontend / "index.html")


@app.get("/api/metadata")
def get_metadata():
    return metadata()


@app.post("/api/grade", response_model=GradeResult)
def grade(card: GradeRequest):
    return grade_card(card)


def recognize_image(content, disposition):
    try:
        with Image.open(BytesIO(content)) as image:
            if image.width * image.height > 32_000_000 or min(image.size) < 80:
                raise HTTPException(422, "请上传宽高至少 80 像素且总像素不超过 3200 万的截图。")
            rgb = np.array(ImageOps.exif_transpose(image).convert("RGB"))
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError) as exc:
        raise HTTPException(422, "无法读取截图，请检查图片格式。") from exc

    card = detect_card(cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR))
    lines = read_card(card)
    height, width = card.image.shape[:2]
    parsed = parse_card(lines, width, height)
    capacity_line = next((line for line in lines if line.y < .25 * height and line.x > .55 * width
                          and CAPACITY.fullmatch(normalize(line.text).strip())), None)
    dots = count_rank_dots(card)
    rank = resolve_rank(dots, parsed["capacity"], capacity_line.confidence if capacity_line else 0)
    polarity = detect_polarity(card, capacity_line)
    data = grade_card(GradeRequest(category=parsed["category"], rank=rank, disposition=disposition,
                                   stats=parsed.pop("stats")[:12]))
    if not parsed["weapon"]:
        data.warnings.append("未确认武器，请从武器列表中选择。")
    if polarity == "unknown":
        data.warnings.append("未确认极性，请检查卡面右上角。")
    if dots is not None and parsed["capacity"] is not None and dots != parsed["capacity"] - 10:
        data.warnings.append(f"检测到 {dots} 个蓝点，容量识别为 {parsed['capacity']}，请核对等级 {rank}。")
    if parsed["mr"] is None or parsed["rerolls"] is None:
        data.warnings.append("段位或循环次数识别不完整，请检查卡片底栏。")
    parsed.pop("category")
    return Recognition(**data.model_dump(), **parsed, polarity=polarity, raw_ocr=lines)


@app.post("/api/recognize", response_model=Recognition)
async def recognize(file: UploadFile = File(...), disposition: float = Form(DEFAULT_DISPOSITION, gt=0, le=100)):
    limit = 20 * 1024 * 1024
    content = await file.read(limit + 1)
    if len(content) > limit:
        raise HTTPException(413, "截图大小不能超过 20 MB。")
    return await run_in_threadpool(recognize_image, content, disposition)


app.mount("/static", StaticFiles(directory=frontend), name="static")
