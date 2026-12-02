# 转换配方的本机小步骤（去背景、裁边、补边、缩放）：Pillow + NumPy，不要 look.py。
#   python imgops.py <步骤> <原图> <输出 png> '<参数 JSON>'
# 步骤和参数（app/convert.mjs 的 STEP_TYPES 理过，这里不再查范围）：
#   cut-bg  { tol, edge? }                  从四边起，和边上主色差不到 tol 的、连成一片的像素变透明；
#                                           edge = 收边几圈（0 = 不收）：透明处旁边几圈里背景色和里面颜色混出来的过渡像素去掉或换色
#   trim    { tol, margin }                 裁掉四周的空白：透明的，或和边上主色差不到 tol 的；裁完四周留 margin 像素
#   pad     { px?, ratio?: [w, h], color? }  每边先加 px 像素，再补成 ratio 的比例（居中）；color 不写 = 透明
#   resize  { long? | scale?, nearest? }     长边缩放到 long 像素，或按倍数 scale；nearest = 最近邻（像素画），不然 Lanczos
# stdout 一行 JSON：{ "size": [宽, 高], ... }（每步多几项，记进出图记录）。原图不动。
import json, sys
import numpy as np
from PIL import Image, ImageDraw


def rgba(img):
    return img.convert('RGBA') if img.mode != 'RGBA' else img


def edge_color(a):
    """四边不透明像素的主色（每个通道取中位数）；四边全透明返回 None"""
    ring = np.concatenate([a[0], a[-1], a[:, 0], a[:, -1]])
    ring = ring[ring[:, 3] >= 128]
    return None if not len(ring) else np.median(ring[:, :3], 0)


def near_mask(a, bg, tol):
    """和 bg 差不到 tol 的不透明像素（RGB 欧氏距离）"""
    d = np.sqrt(((a[..., :3].astype(np.float32) - bg) ** 2).sum(-1))
    return (d < tol) & (a[..., 3] >= 128)


def cut_bg(img, p):
    a = np.array(rgba(img))
    bg = edge_color(a)
    if bg is None:
        return img, {'skipped': 'already'}
    near = near_mask(a, bg, p['tol'])
    ring = np.concatenate([near[0], near[-1], near[:, 0], near[:, -1]])
    op = np.concatenate([a[0, :, 3], a[-1, :, 3], a[:, 0, 3], a[:, -1, 3]]) >= 128
    # 四边有四成以上不像背景色（场景图、人物贴边）就不去，免得在画面里挖洞
    if ring[op].mean() < 0.6:
        return img, {'skipped': 'busy'}
    # 只去和四边连成一片的：在「像背景」的图上从四边灌水（Pillow 的 floodfill 是 C 写的，大图也快）
    # .copy()：新版 Pillow 的 fromarray 和数组共用内存、只读，floodfill 写不进去也不报错
    m = Image.fromarray(np.where(near, 255, 0).astype(np.uint8)).copy()
    h, w = near.shape
    for x, y in [(x, 0) for x in range(w)] + [(x, h - 1) for x in range(w)] + [(0, y) for y in range(h)] + [(w - 1, y) for y in range(h)]:
        if m.getpixel((x, y)) == 255:
            ImageDraw.floodfill(m, (x, y), 128)
    gone = np.array(m) == 128
    a[gone, 3] = 0
    info = {'removed': int(gone.sum()), 'color': '#%02x%02x%02x' % tuple(int(c) for c in bg)}
    if p.get('edge'):
        info.update(defringe(a, bg, p['edge'], p['tol']))
    return Image.fromarray(a), info


NB8 = [(dy, dx) for dy in (-1, 0, 1) for dx in (-1, 0, 1) if dy or dx]


def shift(x, dy, dx, fill):
    """out[y, x] = x[y + dy, x + dx]，出界的填 fill"""
    h, w = x.shape[:2]
    pad = [(1, 1), (1, 1)] + [(0, 0)] * (x.ndim - 2)
    return np.pad(x, pad, constant_values=fill)[1 + dy:1 + dy + h, 1 + dx:1 + dx + w]


def defringe(a, bg, n, tol):
    """收边：透明处旁边 n 圈不透明像素，看成「背景色 × α + 里面颜色 × (1 − α)」混出来的，估 α。
    里面颜色 F = 往里一圈的邻居里离背景色最远的那个（从第 n + 1 圈一圈圈往外传）。
    α ≥ 0.5 → 变透明；0.15 ≤ α < 0.5 → 换成 F；像素离「背景色—F」这条线太远（不是混出来的颜色）或 F 本身就像背景色 → 不动。
    只出全透明 / 全不透明，人物本来的描边（α ≈ 0）不动。a 原地改。"""
    rgb = a[..., :3].astype(np.float32)
    bg = np.asarray(bg, np.float32)
    # 每个像素到透明处的圈数（8 邻接），只算到 n + 1
    ring = np.where(a[..., 3] < 128, 0, n + 2).astype(np.int32)
    for k in range(1, n + 2):
        prev = ring == k - 1
        near = np.zeros_like(prev)
        for dy, dx in NB8:
            near |= shift(prev, dy, dx, False)
        ring[(ring > k) & near] = k
    deep = ring >= n + 1
    F = np.where(deep[..., None], rgb, 0)
    has = deep.copy()
    for k in range(n, 0, -1):
        cur = ring == k
        best = np.full(ring.shape, -1.0, np.float32)
        for dy, dx in NB8:
            ok = shift(has, dy, dx, False) & cur & (shift(ring, dy, dx, 0) > k)
            c = shift(F, dy, dx, 0)
            d = ((c - bg) ** 2).sum(-1)
            take = ok & (d > best)
            F[take] = c[take]
            best[take] = d[take]
        has |= cur & (best >= 0)
    cand = (ring >= 1) & (ring <= n) & has
    v = bg - F                                   # F → 背景色
    L2 = (v ** 2).sum(-1)
    alpha = ((rgb - F) * v).sum(-1) / np.maximum(L2, 1)
    off = np.sqrt(((rgb - F - alpha[..., None] * v) ** 2).sum(-1))   # 离那条线多远
    mix = cand & (L2 >= (2 * tol) ** 2) & (off <= np.maximum(tol, 0.25 * np.sqrt(L2)))
    cut = mix & (alpha >= 0.5)
    fix = mix & (alpha >= 0.15) & (alpha < 0.5)
    a[cut, 3] = 0
    a[fix, :3] = np.clip(np.round(F[fix]), 0, 255).astype(np.uint8)
    return {'edgeCut': int(cut.sum()), 'edgeFixed': int(fix.sum())}


def trim(img, p):
    a = np.array(rgba(img))
    keep = a[..., 3] >= 128
    if keep.all():  # 没有透明的：按边上主色认空白
        bg = edge_color(a)
        keep = ~near_mask(a, bg, p['tol'])
    ys, xs = np.nonzero(keep)
    if not len(xs):
        return img, {'skipped': 'empty'}
    m = p['margin']
    box = (max(0, xs.min() - m), max(0, ys.min() - m), min(a.shape[1], xs.max() + 1 + m), min(a.shape[0], ys.max() + 1 + m))
    return rgba(img).crop(box), {'box': list(map(int, box))}


def pad(img, p):
    img = rgba(img)
    color = tuple(int(p['color'][i:i + 2], 16) for i in (1, 3, 5)) + (255,) if p.get('color') else (0, 0, 0, 0)
    w, h = img.size
    px = p.get('px') or 0
    W, H = w + 2 * px, h + 2 * px
    if p.get('ratio'):
        rw, rh = p['ratio']
        if W * rh > H * rw:
            H = -(-W * rh // rw)
        else:
            W = -(-H * rw // rh)
    out = Image.new('RGBA', (W, H), color)
    out.paste(img, ((W - w) // 2, (H - h) // 2), img)
    return out, {'from': [w, h]}


def resize(img, p):
    w, h = img.size
    s = p['long'] / max(w, h) if p.get('long') else p['scale']
    W, H = max(1, round(w * s)), max(1, round(h * s))
    return img.resize((W, H), Image.NEAREST if p.get('nearest') else Image.LANCZOS), {'from': [w, h]}


OPS = {'cut-bg': cut_bg, 'trim': trim, 'pad': pad, 'resize': resize}


def main():
    op, src, out, params = sys.argv[1], sys.argv[2], sys.argv[3], json.loads(sys.argv[4])
    if op not in OPS:
        raise SystemExit('没有这种步骤：' + op)
    img = Image.open(src)
    img.load()
    res, info = OPS[op](img, params)
    res.save(out, 'PNG')
    print(json.dumps({'size': list(res.size), **info}, ensure_ascii=False))


if __name__ == '__main__':
    main()
