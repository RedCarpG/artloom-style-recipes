# 给「让 AI 打分」裁手和脸：用 deepghs 的二次元手、脸检测模型（YOLOv8，ONNX）找出位置，从原图裁出来放大，
# 和缩略图一起发给 AI，免得手在 1024 的缩略图里只有几十个像素、数不清手指。
#   python crops.py <模型文件夹> <输出文件夹> <原图1> [原图2 ...]
# 往 stdout 打一行 JSON：{ "<原图>": [ { "kind": "hand"|"face", "conf": 0.8, "box": [x0,y0,x1,y1], "file": "<裁好的 png>", "unsure": true? } ] }
# 手看两遍：缩到 640 按模型门槛找一遍；宽幅大图里手只有几十像素会漏（比如宽图里的六指手），再缩到 1024、门槛放低找一遍补上，
# 补上的标 unsure（常把冰链、冰棱当成手，让看图的模型自己分辨）
# 每张原图按 路径+修改时间 缓存结果，原图没变就不重新检测。要 onnxruntime、Pillow、NumPy。
import hashlib, json, os, sys
import numpy as np
from PIL import Image
import onnxruntime as ort

# 模型文件、置信度门槛（模型自带 threshold.json 里的值）、每张图最多裁几个、框往外扩多少、裁出来的长边
KINDS = {
    'hand': ('hand_detect_v1.0_s.onnx', 0.395, 3, 0.45),
    'face': ('face_detect_v1.4_s.onnx', 0.307, 1, 0.25),
}
SIZE = 640
EXTRA = {'hand': (1024, 0.2)}  # 第二遍：缩到多大、门槛
CROP_LONG = 384
VERSION = 3  # 改了裁法就加一，旧缓存作废（3：透明图铺白底）


def letterbox(img, size=None):
    size = size or SIZE
    w, h = img.size
    s = size / max(w, h)
    nw, nh = round(w * s), round(h * s)
    canvas = Image.new('RGB', (size, size), (114, 114, 114))
    px, py = (size - nw) // 2, (size - nh) // 2
    canvas.paste(img.resize((nw, nh), Image.BILINEAR), (px, py))
    x = np.asarray(canvas, dtype=np.float32).transpose(2, 0, 1)[None] / 255.0
    return x, s, px, py


def iou(a, b):
    ix = max(0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = ix * iy
    return inter / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter + 1e-9)


def detect(sess, x, s, px, py, w, h, thr, keep):
    out = sess.run(None, {sess.get_inputs()[0].name: x})[0][0]  # [5, N]：cx, cy, w, h, conf
    if out.shape[0] > out.shape[1]:
        out = out.T
    conf = out[4]
    idx = np.where(conf >= thr)[0]
    boxes = []
    for i in idx[np.argsort(-conf[idx])]:
        cx, cy, bw, bh = out[0, i], out[1, i], out[2, i], out[3, i]
        b = [(cx - bw / 2 - px) / s, (cy - bh / 2 - py) / s, (cx + bw / 2 - px) / s, (cy + bh / 2 - py) / s]
        b = [max(0, min(w, b[0])), max(0, min(h, b[1])), max(0, min(w, b[2])), max(0, min(h, b[3]))]
        if b[2] - b[0] < 4 or b[3] - b[1] < 4 or any(iou(b, o[0]) > 0.45 for o in boxes):
            continue
        boxes.append((b, float(conf[i])))
        if len(boxes) >= keep:
            break
    return boxes


def crop(img, b, pad):
    w, h = img.size
    bw, bh = b[2] - b[0], b[3] - b[1]
    side = max(bw, bh) * (1 + pad * 2)  # 裁成正方形，带上手腕、袖口这些周围的东西
    cx, cy = (b[0] + b[2]) / 2, (b[1] + b[3]) / 2
    x0, y0 = max(0, cx - side / 2), max(0, cy - side / 2)
    x1, y1 = min(w, cx + side / 2), min(h, cy + side / 2)
    c = img.crop((round(x0), round(y0), round(x1), round(y1)))
    k = CROP_LONG / max(c.size)
    return c.resize((max(1, round(c.size[0] * k)), max(1, round(c.size[1] * k))), Image.LANCZOS)


def main():
    models, outdir, srcs = sys.argv[1], sys.argv[2], sys.argv[3:]
    os.makedirs(outdir, exist_ok=True)
    sessions = {}
    result = {}
    for src in srcs:
        try:
            key = hashlib.sha1(f'{os.path.abspath(src).lower()}|{os.path.getmtime(src)}|{VERSION}'.encode()).hexdigest()[:16]
            cache = os.path.join(outdir, key + '.json')
            if os.path.exists(cache):
                with open(cache, encoding='utf-8') as f:
                    found = json.load(f)
                if all(os.path.exists(c['file']) for c in found):
                    result[src] = found
                    continue
            img = Image.open(src)
            if img.mode in ('RGBA', 'LA') or (img.mode == 'P' and 'transparency' in img.info):
                # 透明背景的图铺到白底上：直接转 RGB 会露出透明处藏着的颜色（常常是黑的），检测和给 AI 看的放大图都不对
                rgba = img.convert('RGBA')
                img = Image.alpha_composite(Image.new('RGBA', rgba.size, (255, 255, 255, 255)), rgba)
            img = img.convert('RGB')
            w, h = img.size
            lb = {SIZE: letterbox(img)}
            found = []
            for kind, (fname, thr, keep, pad) in KINDS.items():
                if kind not in sessions:
                    sessions[kind] = ort.InferenceSession(os.path.join(models, fname), providers=['CPUExecutionProvider'])
                hits = [(b, c, False) for b, c in detect(sessions[kind], *lb[SIZE], w, h, thr, keep)]
                if kind in EXTRA and len(hits) < keep:
                    size, low = EXTRA[kind]
                    lb.setdefault(size, letterbox(img, size))
                    for b, c in detect(sessions[kind], *lb[size], w, h, low, keep):
                        if len(hits) < keep and all(iou(b, o) < 0.3 for o, _, _ in hits):
                            hits.append((b, c, c < thr))
                for n, (b, conf, unsure) in enumerate(hits):
                    out = os.path.join(outdir, f'{key}-{kind}{n + 1}.png')
                    crop(img, b, pad).save(out)
                    found.append({'kind': kind, 'conf': round(conf, 3), 'box': [round(v) for v in b], 'file': out, **({'unsure': True} if unsure else {})})
            with open(cache, 'w', encoding='utf-8') as f:
                json.dump(found, f, ensure_ascii=False)
            result[src] = found
        except Exception as e:  # 一张图出错不影响别的
            result[src] = {'error': str(e)}
    # 按 UTF-8 写字节：中文 Windows 上 Python 往管道写默认用 GBK，chat.mjs 按 UTF-8 读，
    # 出图文件名全是中文，键对不上，裁好的图就一张也附不上
    sys.stdout.buffer.write(json.dumps(result, ensure_ascii=False).encode('utf-8'))


if __name__ == '__main__':
    main()
