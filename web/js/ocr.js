// Pure browser PP-OCRv4 (Det + Rec) powered by self-hosted onnxruntime-web WASM.
import { cropCanvas } from "./vision.js";

const CACHE_NAME = "warframe-riven-ocr-models-v1";
const DET_MODEL_URL = "./models/ch_PP-OCRv4_det_infer.onnx";
const REC_MODEL_URL = "./models/ch_PP-OCRv4_rec_infer.onnx";
const DICT_URL = "./models/ppocr_keys.txt";

let enginePromise = null;

async function fetchWithCache(url, onProgress) {
  if ("caches" in window) {
    try {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(url);
      if (cached) {
        const buf = await cached.arrayBuffer();
        onProgress?.(buf.byteLength, buf.byteLength);
        return new Uint8Array(buf);
      }
    } catch {
      // Cache API unavailable in some private contexts; fall through to network.
    }
  }

  const response = await fetch(url);
  if (!response.ok) throw new Error(`模型下载失败 (${response.status}): ${url}`);

  const total = Number(response.headers.get("content-length")) || 0;
  let bytes;
  if (response.body && response.body.getReader) {
    const reader = response.body.getReader();
    const chunks = [];
    let loaded = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.byteLength;
      onProgress?.(loaded, total);
    }
    bytes = new Uint8Array(loaded);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
  } else {
    bytes = new Uint8Array(await response.arrayBuffer());
    onProgress?.(bytes.byteLength, bytes.byteLength);
  }

  if ("caches" in window) {
    try {
      const cache = await caches.open(CACHE_NAME);
      await cache.put(
        url,
        new Response(bytes, { headers: { "Content-Type": "application/octet-stream" } })
      );
    } catch {
      // Ignore quota errors.
    }
  }
  return bytes;
}

export function initOcrEngine(onStatus) {
  if (enginePromise) return enginePromise;
  enginePromise = (async () => {
    const ort = window.ort;
    if (!ort) throw new Error("onnxruntime-web 未加载。");
    ort.env.wasm.wasmPaths = new URL("./vendor/ort/", window.location.href).href;
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.simd = true;

    const progress = { det: [0, 4745517], rec: [0, 10857958] };
    const report = () => {
      const loaded = progress.det[0] + progress.rec[0];
      const total = progress.det[1] + progress.rec[1];
      const pct = total ? Math.min(100, Math.round((loaded / total) * 100)) : 0;
      onStatus?.(`正在加载浏览器 OCR 模型 (${pct}%)…`);
    };

    report();
    const [detBytes, recBytes, dictText] = await Promise.all([
      fetchWithCache(DET_MODEL_URL, (l, t) => {
        progress.det = [l, t || progress.det[1]];
        report();
      }),
      fetchWithCache(REC_MODEL_URL, (l, t) => {
        progress.rec = [l, t || progress.rec[1]];
        report();
      }),
      fetch(DICT_URL).then(r => {
        if (!r.ok) throw new Error("词典文件加载失败");
        return r.text();
      }),
    ]);

    onStatus?.("正在初始化 WASM 推理引擎…");
    const opts = { executionProviders: ["wasm"], graphOptimizationLevel: "all" };
    const [detSession, recSession] = await Promise.all([
      ort.InferenceSession.create(detBytes, opts),
      ort.InferenceSession.create(recBytes, opts),
    ]);

    const rawLines = dictText.replace(/\r\n/g, "\n").split("\n");
    if (rawLines.length && rawLines[rawLines.length - 1] === "") rawLines.pop();
    // Exact RapidOCR CTCLabelDecode layout: index 0 = blank, 1..N = dict, N+1 = space
    const charset = ["blank", ...rawLines, " "];

    return { ort, detSession, recSession, charset };
  })().catch(err => {
    enginePromise = null;
    throw err;
  });
  return enginePromise;
}

function rgbaToBgrNchw(rgba, width, height) {
  const hw = width * height;
  const tensor = new Float32Array(3 * hw);
  for (let i = 0; i < hw; i++) {
    const r = rgba[i * 4];
    const g = rgba[i * 4 + 1];
    const b = rgba[i * 4 + 2];
    tensor[i] = (b / 255.0 - 0.5) / 0.5;
    tensor[hw + i] = (g / 255.0 - 0.5) / 0.5;
    tensor[2 * hw + i] = (r / 255.0 - 0.5) / 0.5;
  }
  return tensor;
}

function dilate3x3(mask, width, height) {
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!mask[y * width + x]) continue;
      const y0 = Math.max(0, y - 1), y1 = Math.min(height - 1, y + 1);
      const x0 = Math.max(0, x - 1), x1 = Math.min(width - 1, x + 1);
      for (let ny = y0; ny <= y1; ny++) {
        for (let nx = x0; nx <= x1; nx++) out[ny * width + nx] = 1;
      }
    }
  }
  return out;
}

function extractDetBoxes(prob, detW, detH, origW, origH) {
  const thresh = 0.3;
  const boxThresh = 0.5;
  const unclipRatio = 1.6;

  const rawMask = new Uint8Array(detW * detH);
  for (let i = 0; i < detW * detH; i++) {
    if (prob[i] > thresh) rawMask[i] = 1;
  }
  const mask = dilate3x3(rawMask, detW, detH);

  const visited = new Uint8Array(detW * detH);
  const queue = new Int32Array(detW * detH);
  const boxes = [];

  for (let y = 0; y < detH; y++) {
    for (let x = 0; x < detW; x++) {
      const start = y * detW + x;
      if (!mask[start] || visited[start]) continue;
      let head = 0, tail = 0;
      queue[tail++] = start;
      visited[start] = 1;
      let minX = x, maxX = x, minY = y, maxY = y;

      while (head < tail) {
        const cur = queue[head++];
        const cx = cur % detW;
        const cy = (cur - cx) / detW;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        if (cx > 0 && mask[cur - 1] && !visited[cur - 1]) {
          visited[cur - 1] = 1;
          queue[tail++] = cur - 1;
        }
        if (cx + 1 < detW && mask[cur + 1] && !visited[cur + 1]) {
          visited[cur + 1] = 1;
          queue[tail++] = cur + 1;
        }
        if (cy > 0 && mask[cur - detW] && !visited[cur - detW]) {
          visited[cur - detW] = 1;
          queue[tail++] = cur - detW;
        }
        if (cy + 1 < detH && mask[cur + detW] && !visited[cur + detW]) {
          visited[cur + detW] = 1;
          queue[tail++] = cur + detW;
        }
      }

      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      if (bw < 3 || bh < 3) continue;

      // Fast box score (mean probability inside bounding box)
      let scoreSum = 0;
      for (let py = minY; py <= maxY; py++) {
        const off = py * detW;
        for (let px = minX; px <= maxX; px++) scoreSum += prob[off + px];
      }
      const meanScore = scoreSum / (bw * bh);
      if (meanScore < boxThresh) continue;

      // DBNet unclip expansion for axis-aligned text boxes
      const distance = (bw * bh * unclipRatio) / (2 * (bw + bh));
      const ex1 = Math.max(0, minX - distance);
      const ey1 = Math.max(0, minY - distance);
      const ex2 = Math.min(detW, maxX + 1 + distance);
      const ey2 = Math.min(detH, maxY + 1 + distance);

      const sx = origW / detW;
      const sy = origH / detH;
      const x1 = ex1 * sx;
      const y1 = ey1 * sy;
      const x2 = ex2 * sx;
      const y2 = ey2 * sy;
      if (x2 - x1 < 4 || y2 - y1 < 4) continue;

      boxes.push({ x1, y1, x2, y2 });
    }
  }

  // Sort top-to-bottom, left-to-right
  boxes.sort((a, b) => (Math.abs(a.y1 - b.y1) > 10 ? a.y1 - b.y1 : a.x1 - b.x1));
  return boxes;
}

function decodeCtc(outputData, steps, numClasses, charset) {
  let prevIdx = 0;
  let text = "";
  let probSum = 0;
  let count = 0;

  for (let t = 0; t < steps; t++) {
    const off = t * numClasses;
    let bestIdx = 0;
    let bestVal = outputData[off];
    for (let c = 1; c < numClasses; c++) {
      const v = outputData[off + c];
      if (v > bestVal) {
        bestVal = v;
        bestIdx = c;
      }
    }
    if (bestIdx !== 0 && bestIdx !== prevIdx) {
      if (bestIdx < charset.length) {
        text += charset[bestIdx];
        probSum += bestVal;
        count++;
      }
    }
    prevIdx = bestIdx;
  }

  return { text, confidence: count ? probSum / count : 0 };
}

async function runOcrOnCanvas(canvas, engine, offset = [0, 0]) {
  const { ort, detSession, recSession, charset } = engine;
  const origW = canvas.width;
  const origH = canvas.height;

  // Match backend/ocr_engine.py scaling + RapidOCR Det limit_side_len=736 (min)
  const upScale = Math.min(2.0, 1700 / Math.max(origW, origH));
  const sw = origW * upScale;
  const sh = origH * upScale;
  let detRatio = Math.min(sw, sh) < 736 ? 736 / Math.min(sw, sh) : 1.0;
  if (Math.max(sw, sh) * detRatio > 1408) {
    detRatio = 1408 / Math.max(sw, sh);
  }
  const detW = Math.max(32, Math.round((sw * detRatio) / 32) * 32);
  const detH = Math.max(32, Math.round((sh * detRatio) / 32) * 32);

  const detCanvas = document.createElement("canvas");
  detCanvas.width = detW;
  detCanvas.height = detH;
  const dctx = detCanvas.getContext("2d", { willReadFrequently: true });
  dctx.imageSmoothingEnabled = true;
  dctx.imageSmoothingQuality = "high";
  dctx.drawImage(canvas, 0, 0, detW, detH);

  const detRgba = dctx.getImageData(0, 0, detW, detH).data;
  const detTensor = new ort.Tensor("float32", rgbaToBgrNchw(detRgba, detW, detH), [1, 3, detH, detW]);
  const detOut = await detSession.run({ [detSession.inputNames[0]]: detTensor });
  const probTensor = detOut[detSession.outputNames[0]];
  const boxes = extractDetBoxes(probTensor.data, detW, detH, origW, origH);

  const recH = 48;
  const lines = [];
  const [ox, oy] = offset;

  for (const box of boxes) {
    const bw = Math.max(1, box.x2 - box.x1);
    const bh = Math.max(1, box.y2 - box.y1);
    const resizedW = Math.max(8, Math.min(960, Math.ceil((bw / bh) * recH)));
    const recW = Math.max(resizedW, 32);

    const recCanvas = document.createElement("canvas");
    recCanvas.width = recW;
    recCanvas.height = recH;
    const rctx = recCanvas.getContext("2d", { willReadFrequently: true });
    rctx.fillStyle = "#000";
    rctx.fillRect(0, 0, recW, recH);
    rctx.imageSmoothingEnabled = true;
    rctx.imageSmoothingQuality = "high";
    rctx.drawImage(canvas, box.x1, box.y1, bw, bh, 0, 0, resizedW, recH);

    const recRgba = rctx.getImageData(0, 0, recW, recH).data;
    const recInput = rgbaToBgrNchw(recRgba, recW, recH);
    // Zero-pad right margin after normalized values (matches PaddleOCR Rec zero padding)
    if (recW > resizedW) {
      const hw = recW * recH;
      for (let y = 0; y < recH; y++) {
        for (let x = resizedW; x < recW; x++) {
          const idx = y * recW + x;
          recInput[idx] = 0;
          recInput[hw + idx] = 0;
          recInput[2 * hw + idx] = 0;
        }
      }
    }

    const recTensor = new ort.Tensor("float32", recInput, [1, 3, recH, recW]);
    const recOut = await recSession.run({ [recSession.inputNames[0]]: recTensor });
    const outTensor = recOut[recSession.outputNames[0]];
    const [, steps, numClasses] = outTensor.dims;
    const { text, confidence } = decodeCtc(outTensor.data, steps, numClasses, charset);

    if (text.trim() && confidence >= 0.5) {
      lines.push({
        text,
        confidence,
        box: [
          [ox + box.x1, oy + box.y1],
          [ox + box.x2, oy + box.y1],
          [ox + box.x2, oy + box.y2],
          [ox + box.x1, oy + box.y2],
        ],
      });
    }
  }
  return lines;
}

function enhanceGrayscale(canvas) {
  const out = document.createElement("canvas");
  out.width = canvas.width;
  out.height = canvas.height;
  const ctx = out.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(canvas, 0, 0);
  const img = ctx.getImageData(0, 0, out.width, out.height);
  const d = img.data;
  let lo = 255, hi = 0;
  const grays = new Uint8Array(out.width * out.height);
  for (let i = 0; i < grays.length; i++) {
    const g = Math.round(0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]);
    grays[i] = g;
    if (g < lo) lo = g;
    if (g > hi) hi = g;
  }
  const span = Math.max(1, hi - lo);
  for (let i = 0; i < grays.length; i++) {
    const v = Math.min(255, Math.max(0, Math.round(((grays[i] - lo) * 255) / span)));
    d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v;
  }
  ctx.putImageData(img, 0, 0);
  return out;
}

export async function readCardCanvas(cardCanvas, engine) {
  const lines = await runOcrOnCanvas(cardCanvas, engine, [0, 0]);
  const w = cardCanvas.width;
  const h = cardCanvas.height;
  const hasCapacity = lines.some(line => {
    const x = line.box.reduce((a, p) => a + p[0], 0) / 4;
    const y = line.box.reduce((a, p) => a + p[1], 0) / 4;
    return y < 0.25 * h && x > 0.55 * w && line.text.trim().startsWith("1");
  });
  if (!hasCapacity) {
    const capX = Math.round(0.65 * w);
    const capY = Math.round(0.035 * h);
    const capCrop = cropCanvas(cardCanvas, capX, capY, w * 0.29, h * 0.155);
    const enhanced = enhanceGrayscale(capCrop);
    const extra = await runOcrOnCanvas(enhanced, engine, [capX, capY]);
    lines.push(...extra);
  }
  return lines;
}
