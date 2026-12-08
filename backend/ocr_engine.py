from pathlib import Path
from threading import Lock

import cv2
import rapidocr
from rapidocr import RapidOCR

from .models import OCRLine

_lock = Lock()
_engine = None


def _read(image, offset=(0, 0)):
    global _engine
    scale = min(2.0, 1700 / max(image.shape[:2]))
    prepared = cv2.resize(image, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)
    with _lock:
        if _engine is None:
            model_dir = Path(rapidocr.__file__).parent / "models"
            models = {
                "Det": "ch_PP-OCRv4_det_infer.onnx",
                "Cls": "ch_ppocr_mobile_v2.0_cls_infer.onnx",
                "Rec": "ch_PP-OCRv4_rec_infer.onnx",
            }
            if any(not (model_dir / model).is_file() for model in models.values()):
                raise RuntimeError("RapidOCR 缺少本地模型，请安装 requirements.txt 中指定的版本。")
            _engine = RapidOCR(params={
                **{f"{stage}.model_path": str(model_dir / model) for stage, model in models.items()},
                "EngineConfig.onnxruntime.intra_op_num_threads": 2,
                "EngineConfig.onnxruntime.inter_op_num_threads": 1,
            })
        result = _engine(prepared)
    if result.boxes is None or result.txts is None:
        return []
    x0, y0 = offset
    return [
        OCRLine(text=text, confidence=float(score), box=[(x0 + x / scale, y0 + y / scale) for x, y in box])
        for box, text, score in zip(result.boxes, result.txts, result.scores)
    ]


def read_card(card):
    lines = _read(card.image)
    height, width = card.image.shape[:2]
    if not any(line.y < .25 * height and line.x > .55 * width and line.text.strip().startswith("1") for line in lines):
        gray = cv2.cvtColor(card.capacity, cv2.COLOR_BGR2GRAY)
        enhanced = cv2.createCLAHE(clipLimit=2).apply(gray)
        lines.extend(_read(enhanced, (round(.65 * width), round(.035 * height))))
    return lines
