# 转换配方的本机小步骤（去背景、裁边、补边、缩放）：Pillow + NumPy，不要 look.py。
#   python imgops.py <步骤> <原图> <输出 png> '<参数 JSON>'
# 步骤和参数（app/convert.mjs 的 STEP_TYPES 理过，这里不再查范围）：
#   cut-bg  { tol, edge?, holes? }          从四边起，和边上主色差不到 tol 的、连成一片的像素变透明；
#                                           holes = 被人物围住、没和四边连着的背景也去掉：面积至少这么多像素的才去（0 / 不写 = 不去）
#                                           edge = 收边几圈（0 = 不收）：透明处旁边几圈里背景色和里面颜色混出来的过渡像素去掉或换色，
#                                           再按背景色的色相去溢色（背景色映在头发、描边上的那层颜色）
#   cut-at  { points: [{ x, y, tol }], edge? } 在结果图上点的几处（app/convert.mjs 的 cutAtRun）：从点到的像素起，和它颜色差不到 tol、
#                                           上下左右连成一片的变透明；edge = 只在新去掉的地方旁边收边几圈，同 cut-bg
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
    if p.get('holes'):
        hole = big_parts(near & ~gone, p['holes'])
        a[hole, 3] = 0
        info['holes'] = int(hole.sum())
    if p.get('edge'):
        info.update(defringe(a, bg, p['edge'], p['tol']))
        info.update(despill(a, bg, p['edge'], p['tol']))
    return Image.fromarray(a), info


def cut_at(img, p):
    a = np.array(rgba(img))
    h, w = a.shape[:2]
    removed = 0
    for q in p['points']:
        x, y = q['x'], q['y']
        if not (0 <= x < w and 0 <= y < h) or a[y, x, 3] < 128:   # 点在图外、点在已经透明的地方：不动
            continue
        bg = a[y, x, :3].astype(np.float32)
        m = Image.fromarray(np.where(near_mask(a, bg, q['tol']), 255, 0).astype(np.uint8)).copy()
        ImageDraw.floodfill(m, (x, y), 128)
        gone = np.array(m) == 128
        removed += int(gone.sum())
        a[gone, 3] = 0
        if p.get('edge'):
            # 收边在整张上算，只把新去掉的这块旁边的拿过来，别处不动
            b = a.copy()
            defringe(b, bg, p['edge'], q['tol'])
            despill(b, bg, p['edge'], q['tol'])
            near = gone
            for _ in range(p['edge'] * 2):
                grow = near.copy()
                for dy, dx in NB8:
                    grow |= shift(near, dy, dx, False)
                near = grow
            a[near] = b[near]
    return Image.fromarray(a), {'removed': removed}


def big_parts(mask, min_area):
    """mask 里 8 邻接连成一片、面积 ≥ min_area 的那些块。没有 scipy：每个像素记一个「代表」的序号，
    反复取自己和邻居里最小的、再顺着代表往上跳（指针跳跃），几轮就收敛。只在 mask 的外框里算。"""
    out = np.zeros_like(mask)
    ys, xs = np.nonzero(mask)
    if len(ys) < min_area:
        return out
    y0, y1, x0, x1 = ys.min(), ys.max() + 1, xs.min(), xs.max() + 1
    m = mask[y0:y1, x0:x1]
    BIG = m.size
    idx = np.arange(m.size).reshape(m.shape)
    lab = np.where(m, idx, BIG)
    while True:
        low = lab.copy()
        for dy, dx in NB8:
            low = np.minimum(low, shift(lab, dy, dx, BIG))
        low = np.where(m, low, BIG)
        flat = low.ravel()
        while True:                                  # 指针跳跃：代表的代表
            nxt = np.minimum(flat, np.append(flat, BIG)[flat])
            if (nxt == flat).all():
                break
            flat = nxt
        low = flat.reshape(m.shape)
        if (low == lab).all():
            break
        lab = low
    cnt = np.bincount(lab[m], minlength=BIG)
    out[y0:y1, x0:x1] = m & (np.append(cnt, 0)[lab] >= min_area)
    return out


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
    ring = rings(a, n)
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


def rings(a, n):
    """每个不透明像素到透明处的圈数（8 邻接），只算到 n + 1；透明的 = 0"""
    ring = np.where(a[..., 3] < 128, 0, n + 2).astype(np.int32)
    for k in range(1, n + 2):
        prev = ring == k - 1
        near = np.zeros_like(prev)
        for dy, dx in NB8:
            near |= shift(prev, dy, dx, False)
        ring[(ring > k) & near] = k
    return ring


def despill(a, bg, n, tol, cone=30):
    """去溢色：透明处旁边 n 圈里，色相和背景色差不到 cone 度的像素，把多出来的背景色色彩去掉。
    颜色拆成「灰度（三通道平均）+ 色彩」，色彩再拆成顺着背景色色彩的 s 和横着的 t：
    色相夹角 = atan(t / s)，压到 cone 度（s 压到 t / tan(cone)），灰度不变，所以黑描边、深色衣服不会变亮变暗。
    色彩淡的像素（t 不到背景色色彩的一半，灰白发梢、描边上的灰绿）色相说不准，按 t 的比例再多压一些，越淡越接近压成灰；
    色彩浓的（青色、蓝头发）只按夹角算，夹角够大就一点不动。
    去掉的那份 ≥ 背景色色彩的一半（一半以上是背景色），而且本来就和背景色差不到 2 × tol → 直接变透明。
    背景色本身几乎没有色彩（白底、灰底）就不做：没有色相可言。a 原地改。"""
    bg = np.asarray(bg, np.float32)
    c = bg - bg.mean()
    cl = np.sqrt((c ** 2).sum())
    if cl < 24:
        return {'despill': 0, 'spillCut': 0}
    u = c / cl
    nfix = ncut = 0
    for _ in range(n):                           # 去掉的像素露出新的边，再看一遍（最多 n 遍）
        ring = rings(a, n)
        band = (ring >= 1) & (ring <= n)
        rgb = a[..., :3].astype(np.float32)
        p = rgb - rgb.mean(-1, keepdims=True)
        s = (p * u).sum(-1)
        t = np.sqrt(np.maximum((p ** 2).sum(-1) - s ** 2, 0))
        keep = t / np.tan(np.radians(cone)) * np.minimum(1, t / (0.5 * cl))
        drop = np.maximum(s - keep, 0)
        hit = band & (drop >= 3)
        cut = hit & (drop >= 0.5 * cl) & (((rgb - bg) ** 2).sum(-1) < (2 * tol) ** 2)
        fix = hit & ~cut
        new = np.clip(np.round(rgb - drop[..., None] * u), 0, 255).astype(np.uint8)
        a[fix, :3] = new[fix]
        a[cut, 3] = 0
        nfix += int(fix.sum())
        ncut += int(cut.sum())
        if not cut.any():
            break
    return {'despill': nfix, 'spillCut': ncut}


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


OPS = {'cut-bg': cut_bg, 'cut-at': cut_at, 'trim': trim, 'pad': pad, 'resize': resize}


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
