# 修手、修脸的「裁出来、修好、贴回去」：
#   python patch.py crop  <原图> <x0,y0,x1,y1（检测框）> <输出 png>
#     按检测框往外多留一圈（手 1.2 倍框边、脸 0.6 倍），裁成方块（碰到原图边就截掉），
#     按原分辨率裁，长边不到 1024 就放大到 1024（即梦、Qwen 给太小的图会糊）。
#     stdout 一行 JSON：{ "box": [裁的范围 x0,y0,x1,y1], "size": [输出宽, 高] }
#   python patch.py paste <原图> <修好的图> <裁的范围 x0,y0,x1,y1> <输出>
#     修好的图比例不对就居中裁掉多的，缩回裁的范围那么大，贴回原位；四边羽化（贴着原图边的那边不羽化），免得看得出方框。
#     stdout 一行 JSON：{ "feather": 羽化像素, "out": 输出 }
# 实测（2560×1440 的宽图，一只六指手，裁 542×461）：即梦修完贴回，羽化 37px，接缝看不出来。
#
# 局部重绘（用户自己圈的范围，不是检测框）：
#   python patch.py region <原图> <x0,y0,x1,y1 或 遮罩 png> <输出前缀>
#     遮罩 png 和原图一样大（不一样就缩放），带透明的按透明度、不带的按亮度，过半算「要重画」。
#     圈的范围外扩一圈留上下文，凑成最接近的常见比例（1:1、4:3、16:9……，在原图里挪，不够才截），
#     缩放到长边 1024、宽高是 8 的倍数（SDXL 的尺寸），输出：
#       <前缀>-crop.png  裁块（RGB，透明的图铺白底）
#       <前缀>-mask.png  遮罩（按原图分辨率裁，和裁的范围一样大；白 = 要重画），贴回时用
#       <前缀>-comfy.png 给 ComfyUI 的：裁块 + 透明度（要重画的地方透明，往外扩一点再羽化）。LoadImage 的 MASK 就是它
#       <前缀>-mark.png  给在线模型的第二张图：要重画的地方涂成半透明红色、描红边，模型照它找范围
#     stdout：{ "box": [裁的范围], "bbox": [圈的范围], "size": [裁块宽, 高], "ratio": "4:3" }
#   python patch.py paste-mask <原图> <重画好的图> <裁的范围 x0,y0,x1,y1> <遮罩 png> <输出>
#     和 paste 一样缩回去，但只在遮罩里替换：遮罩先往里收一圈再模糊（羽化在圈的范围里面），
#     再乘回原来的遮罩，所以遮罩外的像素一个都不变。
#
# 透明背景的图（PNG/WebP 带透明，比如 Seedream 5.5 出的透明背景图）：
#   裁的时候铺到白底上再给模型（直接转 RGB 会露出透明处藏着的颜色，常常是黑的）；
#   贴回时，从裁块边上原来透明的地方往里找连成一片的白底，把它变回透明，人物（包括修掉、修出来的手指）照修好的样子；
#   原来不透明、修完还在的白色（衣服、高光）不会被当成背景。
import json, os, sys
import numpy as np
from PIL import Image, ImageChops, ImageDraw, ImageFilter

PAD = {'hand': 1.2, 'face': 0.6}
MIN_LONG = 1024
FEATHER = 0.08  # 羽化宽度 = 裁块短边 × 这个比例
WHITE_NEAR = 24  # 离纯白多近算「白底」（RGB 三个通道里最大的差）


def has_alpha(img):
    """真有透明像素才算：全不透明的 RGBA 照普通图处理。"""
    if img.mode in ('RGBA', 'LA') or (img.mode == 'P' and 'transparency' in img.info):
        return img.convert('RGBA').getchannel('A').getextrema()[0] < 255
    return False


def on_white(img):
    """透明的图铺到白底上，返回 RGB。"""
    rgba = img.convert('RGBA')
    bg = Image.new('RGBA', rgba.size, (255, 255, 255, 255))
    return Image.alpha_composite(bg, rgba).convert('RGB')


def white_to_alpha(fixed, orig_alpha):
    """修好的裁块（白底 RGB）→ RGBA：从原来透明的边上往里，连成一片的白底变透明，边缘按离白多远给半透明并去掉白边。"""
    rgb = np.asarray(fixed.convert('RGB')).astype(np.float32)
    h, w = rgb.shape[:2]
    dist = (255 - rgb).max(axis=2)  # 0 = 纯白
    near = dist <= WHITE_NEAR
    oa = np.asarray(orig_alpha.resize((w, h), Image.BILINEAR))
    # 白底区域：从裁块四边上「原来透明、现在也是白」的点往里灌
    # .copy()：Pillow 12 的 fromarray 和 numpy 共用一块只读内存，不拷贝的话 floodfill 不报错、但一个像素也填不进去
    m = Image.fromarray(np.where(near, 255, 0).astype(np.uint8)).copy()
    for x, y in [(x, 0) for x in range(w)] + [(x, h - 1) for x in range(w)] + [(0, y) for y in range(h)] + [(w - 1, y) for y in range(h)]:
        if oa[y, x] < 128 and m.getpixel((x, y)) == 255:
            ImageDraw.floodfill(m, (x, y), 128)
    bg = np.asarray(m) == 128
    # 挨着白底的一圈也按离白多远给半透明（抗锯齿的边、发丝）
    band = np.asarray(Image.fromarray(bg.astype(np.uint8) * 255).filter(ImageFilter.MaxFilter(5))) > 0
    soft = np.clip(dist / 96.0, 0, 1)
    a = np.where(bg, 0.0, np.where(band, np.maximum(soft, 0.0), 1.0))
    # 半透明的地方把混进去的白色去掉：C = (I - (1 - a)·255) / a
    safe = np.maximum(a, 1e-3)[..., None]
    col = np.where(a[..., None] > 0, (rgb - (1 - a[..., None]) * 255) / safe, 255)
    out = np.dstack([np.clip(col, 0, 255), a * 255]).round().astype(np.uint8)
    return Image.fromarray(out, 'RGBA')


def crop(src, box, out, kind='hand'):
    img = Image.open(src)
    img = on_white(img) if has_alpha(img) else img.convert('RGB')
    W, H = img.size
    x0, y0, x1, y1 = box
    side = max(x1 - x0, y1 - y0) * (1 + PAD.get(kind, 1.0))
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    b = [round(max(0, cx - side / 2)), round(max(0, cy - side / 2)), round(min(W, cx + side / 2)), round(min(H, cy + side / 2))]
    c = img.crop(tuple(b))
    if max(c.size) < MIN_LONG:
        k = MIN_LONG / max(c.size)
        c = c.resize((round(c.width * k), round(c.height * k)), Image.LANCZOS)
    c.save(out)
    return {'box': b, 'size': list(c.size)}


def paste(src, fixed, box, out):
    img = Image.open(src)
    alpha = has_alpha(img)
    mode = 'RGBA' if alpha else 'RGB'
    img = img.convert(mode)
    W, H = img.size
    x0, y0, x1, y1 = box
    w, h = x1 - x0, y1 - y0
    f = Image.open(fixed)
    f = on_white(f) if has_alpha(f) else f.convert('RGB')  # 模型给的也可能是透明图：统一成白底再处理
    fr, cr = f.width / f.height, w / h
    if abs(fr - cr) > 0.01:  # 比例变了（即梦按自己的比例出图）：居中裁掉多的
        if fr > cr:
            nw = round(f.height * cr); l = (f.width - nw) // 2
            f = f.crop((l, 0, l + nw, f.height))
        else:
            nh = round(f.width / cr); t = (f.height - nh) // 2
            f = f.crop((0, t, f.width, t + nh))
    f = f.resize((w, h), Image.LANCZOS)
    if alpha:
        f = white_to_alpha(f, img.getchannel('A').crop((x0, y0, x1, y1)))
    r = max(2, round(min(w, h) * FEATHER))
    # 遮罩四周多画 r 再模糊、再裁回来：贴着原图边的那边满格，不会被模糊成半透明
    m = Image.new('L', (w + 2 * r, h + 2 * r), 0)
    ImageDraw.Draw(m).rectangle((0 if x0 == 0 else 2 * r, 0 if y0 == 0 else 2 * r,
                                 w + 2 * r if x1 == W else w, h + 2 * r if y1 == H else h), fill=255)
    m = m.filter(ImageFilter.GaussianBlur(r / 2)).crop((r, r, r + w, r + h))
    img.paste(f, (x0, y0), m)  # 带透明时四个通道（含透明度）一起按羽化遮罩混
    img.save(out)
    return {'feather': r, 'out': out, 'alpha': alpha}


# ---- 局部重绘：用户圈的范围 ----
RATIOS = [(1, 1), (4, 3), (3, 4), (3, 2), (2, 3), (16, 9), (9, 16)]
REGION_LONG = 1024   # 裁块缩放到的长边（SDXL 约 100 万像素；在线模型也够看清）
REGION_PAD = 0.6     # 圈的范围往外多留：长边 × 这个比例（每边一半），至少 REGION_PAD_MIN 像素
REGION_PAD_MIN = 48


def repeat(im, flt, n):
    """小核滤镜连做 n 次（= 半径 n 的方形腐蚀、膨胀）：PIL 的大核 MinFilter、MaxFilter 在大图上很慢。"""
    for _ in range(n):
        im = im.filter(flt)
    return im


def load_mask(spec, size):
    """遮罩：'x0,y0,x1,y1' 是矩形；文件按透明度（带透明的）或亮度，过半算要重画。返回和原图一样大的 L 图（0 / 255）。"""
    W, H = size
    if not os.path.exists(spec):
        x0, y0, x1, y1 = [int(round(float(v))) for v in spec.split(',')]
        x0, x1 = sorted((max(0, min(W, x0)), max(0, min(W, x1))))
        y0, y1 = sorted((max(0, min(H, y0)), max(0, min(H, y1))))
        m = Image.new('L', size, 0)
        if x1 > x0 and y1 > y0:
            ImageDraw.Draw(m).rectangle((x0, y0, x1 - 1, y1 - 1), fill=255)
        return m
    src = Image.open(spec)
    if src.mode in ('RGBA', 'LA') or (src.mode == 'P' and 'transparency' in src.info):
        m = src.convert('RGBA').getchannel('A')
    else:
        m = src.convert('L')
    if m.size != size:
        m = m.resize(size, Image.NEAREST)
    return m.point(lambda v: 255 if v > 127 else 0)


def fit_ratio(bbox, W, H):
    """圈的范围外扩一圈，再凑成最接近的常见比例；在原图里挪，原图不够大才截。返回 (裁的范围, 比例)。"""
    x0, y0, x1, y1 = bbox
    bw, bh = x1 - x0, y1 - y0
    pad = max(REGION_PAD_MIN, max(bw, bh) * REGION_PAD / 2)
    w, h = bw + 2 * pad, bh + 2 * pad
    r = min(RATIOS, key=lambda t: abs(np.log((w / h) / (t[0] / t[1]))))
    if w / h < r[0] / r[1]:
        w = h * r[0] / r[1]
    else:
        h = w * r[1] / r[0]
    w, h = min(w, W), min(h, H)
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    left = min(max(0, cx - w / 2), W - w)
    top = min(max(0, cy - h / 2), H - h)
    box = [round(left), round(top), round(left + w), round(top + h)]
    box[2], box[3] = min(W, box[2]), min(H, box[3])
    return box, f'{r[0]}:{r[1]}'


def region(src, spec, prefix):
    img = Image.open(src)
    base = on_white(img) if has_alpha(img) else img.convert('RGB')
    W, H = base.size
    mask = load_mask(spec, (W, H))
    bbox = mask.getbbox()
    if not bbox:
        raise SystemExit('圈的范围是空的：先在图上框一块或涂一块')
    box, ratio = fit_ratio(list(bbox), W, H)
    cw, ch = box[2] - box[0], box[3] - box[1]
    k = REGION_LONG / max(cw, ch)
    size = (max(8, round(cw * k / 8) * 8), max(8, round(ch * k / 8) * 8))
    crop_img = base.crop(tuple(box)).resize(size, Image.LANCZOS)
    m = mask.crop(tuple(box))
    m.save(prefix + '-mask.png')
    crop_img.save(prefix + '-crop.png')
    # 给 ComfyUI：要重画的地方往外扩一点（贴回时羽化在里面，扩出去的这圈让新画的盖得住接缝），再模糊成软边
    ms = m.resize(size, Image.NEAREST)
    grow = max(1, round(min(size) * 0.006))
    soft = repeat(ms, ImageFilter.MaxFilter(3), grow).filter(ImageFilter.GaussianBlur(grow))
    rgba = crop_img.convert('RGBA')
    rgba.putalpha(soft.point(lambda v: 255 - v))
    rgba.save(prefix + '-comfy.png')
    # 给在线模型：要重画的地方涂半透明红、描一圈红边
    red = Image.new('RGB', size, (255, 40, 40))
    mark = Image.composite(red, crop_img, ms.point(lambda v: 110 if v else 0))
    line = max(2, round(min(size) / 256))  # 红边粗细：1024 的图约 4 像素
    edge = ImageChops.subtract(repeat(ms, ImageFilter.MaxFilter(3), line), ms)
    mark = Image.composite(red, mark, edge)
    mark.save(prefix + '-mark.png')
    return {'box': box, 'bbox': list(bbox), 'size': list(size), 'ratio': ratio}


def paste_mask(src, fixed, box, mask_file, out):
    img = Image.open(src)
    alpha = has_alpha(img)
    img = img.convert('RGBA' if alpha else 'RGB')
    x0, y0, x1, y1 = box
    w, h = x1 - x0, y1 - y0
    f = Image.open(fixed)
    f = on_white(f) if has_alpha(f) else f.convert('RGB')
    fr, cr = f.width / f.height, w / h
    if abs(fr - cr) > 0.01:  # 在线模型按自己的比例出图：居中裁掉多的
        if fr > cr:
            nw = round(f.height * cr); l = (f.width - nw) // 2
            f = f.crop((l, 0, l + nw, f.height))
        else:
            nh = round(f.width / cr); t = (f.height - nh) // 2
            f = f.crop((0, t, f.width, t + nh))
    f = f.resize((w, h), Image.LANCZOS)
    orig = img.crop((x0, y0, x1, y1))
    if alpha:
        f = white_to_alpha(f, orig.getchannel('A'))
    hard = Image.open(mask_file).convert('L')
    if hard.size != (w, h):
        hard = hard.resize((w, h), Image.NEAREST)
    hard = np.asarray(hard) > 127
    ys, xs = np.nonzero(hard)
    if not len(xs):
        raise SystemExit('遮罩是空的，没有要贴回的地方')
    r = int(max(2, min(24, round(min(xs.max() - xs.min() + 1, ys.max() - ys.min() + 1) * 0.06))))
    # 往里收 r 再模糊：边缘照原样往外延（贴着原图边的那边不收），收完再模糊，最后乘回硬遮罩，遮罩外一定是 0
    padded = np.pad(hard, r, mode='edge').astype(np.uint8) * 255
    shrunk = repeat(Image.fromarray(padded), ImageFilter.MinFilter(3), r)
    soft = np.asarray(shrunk.filter(ImageFilter.GaussianBlur(r / 2)))[r:r + h, r:r + w]
    soft = np.where(hard, soft, 0).astype(np.uint8)
    merged = Image.composite(f.convert(img.mode), orig, Image.fromarray(soft, 'L'))
    img.paste(merged, (x0, y0))
    img.save(out)
    return {'feather': r, 'out': out, 'alpha': alpha}


def main():
    cmd, args = sys.argv[1], sys.argv[2:]
    box = lambda s: [int(round(float(v))) for v in s.split(',')]
    if cmd == 'crop':
        res = crop(args[0], box(args[1]), args[2], args[3] if len(args) > 3 else 'hand')
    elif cmd == 'paste':
        res = paste(args[0], args[1], box(args[2]), args[3])
    elif cmd == 'region':
        res = region(args[0], args[1], args[2])
    elif cmd == 'paste-mask':
        res = paste_mask(args[0], args[1], box(args[2]), args[3], args[4])
    else:
        raise SystemExit('不认识的命令：' + cmd)
    sys.stdout.buffer.write(json.dumps(res, ensure_ascii=False).encode('utf-8'))


if __name__ == '__main__':
    main()
