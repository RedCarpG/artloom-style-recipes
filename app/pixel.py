# 「转像素」：把 AI 出的「像素风」图转成严格像素画（整数格、限定调色板、alpha 只有 0 和 255、并掉近色杂点）。
#   python pixel.py <look.py> <原图> <输出 png> [--colors 16] [--long 1024] [--cell 8]
#
# --cell N：不让 look.py 找格子，直接按 N 像素一格缩小（每格取一个原有的像素，不取平均），再用 look.py 的并色（merge_palette）。
#   给 SDXL 系（NoobAI 等）出的「像素风」图用：它们的格子大小不一、边缘发毛，look.py 找格子会猜错
#   （NoobAI 实测：880×1184 的 Q 版小人，找格子要么找不到、要么猜成 22 像素一格糊成一团；
#   按 8 像素一格（SDXL 的 VAE 一格潜空间对 8 像素）缩成 110×148 再并成 16 色，轮廓、发色、眼睛都留得住）。
#
# 转换本身不在这里：调可选的 image-inspection skill 的 look.py `pixel --snap`（找格子、按格心取样还原到原尺寸、
# 在 Lab 里并颜色，规则和 18 张真实 AI 像素图的验证记录见那个 skill 的 references/pixel-art.md）。
# 这里只做两件事：
#   1. 拿 look.py 的 snapped.png（原尺寸，一格一像素）按整数倍最近邻放大到长边约 --long，存成输出：
#      配方页、缩略图、放大看图都按普通图显示，不会被浏览器插值糊掉；除以倍数就是原尺寸。
#   2. stdout 一行 JSON：{ "native": [宽, 高], "scale": 倍数, "colors": 颜色数, "uncertain": 格子不清楚, "cell": 原图每格多少像素,
#      "nogrid": 没找到格子（只并了颜色）, "fixed": 用了 --cell, "bg": --cut-bg 的结果 { cells, color } 或 { skipped: busy / already },
#      "shrink": 图太大、先缩小了几倍再找格子（没缩就没有这一项） }
# --cut-bg 20：并色前去掉纯色背景（见 cut_bg），输出带透明。
# 原图不动。look.py 的报告（findings）是给 AI 自己看的，用户只看并排的图（pixel-art.md：用户看不出也不关心那些数字）。
import argparse, contextlib, importlib.util, io, json, math, os, shutil, sys, tempfile
from PIL import Image


CUT = {'tol': 0, 'result': None}  # --cut-bg：并色前去掉纯色背景（cut_bg），结果记在 result 里给 stdout 的 JSON
MAX_PX = 2048 * 2048  # 自动找格子前，原图超过这么多像素先缩小（见 main）


def load_look(path):
    spec = importlib.util.spec_from_file_location('look', path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    if not hasattr(mod, 'cmd_pixel'):
        raise SystemExit('这个 look.py 没有 pixel 子命令（版本太旧）：' + path)
    # look.py 的 merge_palette 颜色超过 160 种时先把每个通道砍到 5 位（8 档）再并：深青灰背景 (51,60,60) 变成中性灰 (48,48,48)，
    # 黑描边和稍浅的黑衣服落进同一档并成一色（NoobAI 出的深色背景 Q 版小人，缩 8 倍后 1718 种颜色）。
    # 这里先按下面 prequantize 细一点地减到 150 种，它就不会走砍位那一步。根本的修法在 skill 仓库的 look.py 里，修好后这层也不碍事。
    if hasattr(mod, 'merge_palette') and hasattr(mod, 'srgb_to_lab'):
        orig = mod.merge_palette
        mod.merge_palette = lambda native, k, thr: orig(prequantize(mod, cut_bg(mod, native)), k, thr)
    return mod


def cut_bg(look, native):
    """去掉纯色背景：从图的四边开始，和边上主色（四边像素的 Lab 中位数）差不到 tol 的、连成一片的格子变透明。
    背景不再占颜色名额，也吞不掉角色最暗、最亮的颜色（NoobAI 出的绿底 Q 版小人：脸和腰的肤色、拉链、描边都留住了）。
    四边有四成以上不像背景色（场景图、角色贴边）就不去，result 记 skipped，免得在场景里挖洞。"""
    if not CUT['tol']:
        return native
    import numpy as np
    a = native.copy()
    lab = look.srgb_to_lab(a[..., :3])
    op = a[..., 3] >= 128
    edge = np.zeros(op.shape, bool)
    edge[0] = edge[-1] = True
    edge[:, 0] = edge[:, -1] = True
    ring = edge & op
    if not ring.any():  # 四边本来就透明
        CUT['result'] = {'skipped': 'already'}
        return a
    bg = np.median(lab[ring], 0)
    near = (np.sqrt(((lab - bg) ** 2).sum(-1)) < CUT['tol']) & op
    if near[ring].mean() < 0.6:
        CUT['result'] = {'skipped': 'busy'}
        return a
    reach = near & edge
    while True:
        g = reach.copy()
        g[1:] |= reach[:-1]; g[:-1] |= reach[1:]; g[:, 1:] |= reach[:, :-1]; g[:, :-1] |= reach[:, 1:]
        g &= near
        if (g == reach).all():
            break
        reach = g
    a[reach, 3] = 0
    rgb = a[..., :3][ring].reshape(-1, 3)
    CUT['result'] = {'cells': int(reach.sum()), 'color': '#%02x%02x%02x' % tuple(int(v) for v in np.median(rgb, 0))}
    return a


COARSE_MAX = 4096  # prequantize 细并之前最多留几种颜色（NoobAI 小人按 8 像素一格缩完约 1700 种，不受影响）


def coarse_colors(cols, inv, cnt):
    """颜色按 RGB 每通道 2**bits 一档分桶（bits 从 2 往上加），每桶只留像素最多的那个原有颜色（不取平均），直到不超过 COARSE_MAX 种。
    cols：不重复的颜色，inv：每个像素是第几种，cnt：每种多少像素。返回同样的三样"""
    import numpy as np
    for bits in (2, 3, 4, 5, 6):
        q = (cols.astype(np.int64) >> bits)
        bucket = (q[:, 0] << 16) | (q[:, 1] << 8) | q[:, 2]
        order = np.lexsort((-cnt, bucket))  # 同一桶里像素多的排前面
        first = np.ones(len(order), bool)
        first[1:] = bucket[order][1:] != bucket[order][:-1]
        heads = order[first]  # 每桶的代表色
        if len(heads) > COARSE_MAX and bits < 6:
            continue
        b_id = np.cumsum(first) - 1  # order 里每个颜色属于第几个桶
        to = np.empty(len(cols), int)
        to[order] = b_id
        ncnt = np.bincount(to, weights=cnt).astype(cnt.dtype)
        return cols[heads], to[inv], ncnt
    raise AssertionError('unreachable')


def prequantize(look, native, n=150):
    """不透明像素的颜色减到 n 种以内，只用原有的颜色（不取平均，免得发灰）。
    按像素多少从多到少过一遍：离已留下的颜色都在 t（Lab ΔE）以外的留下，以内的并进最近的那个；t 从 2 往上加，直到留下的不超过 n 种。
    只并本来就很近的颜色，差得远的小块颜色（深蓝内搭和深青灰背景差 ΔE 19）留着交给 merge_palette 按颜色数去并。
    （第一版挑「离得最远的」代表色再整组换成像素最多的那个，组太宽，把深蓝内搭换成了背景色。）"""
    import numpy as np
    a = native.copy()
    op = a[..., 3] >= 128
    px = a[..., :3][op]
    if not len(px):
        return a
    cols, inv, cnt = np.unique(px.reshape(-1, 3), axis=0, return_inverse=True, return_counts=True)
    if len(cols) <= n:
        return a
    if len(cols) > COARSE_MAX:
        # 颜色太多（找不到格子的普通插画、照片：原尺寸几十万上百万种）：下面一种一种比的循环要跑好几分钟，转像素会超时。
        # 先按 RGB 分桶，每桶换成桶里像素最多的那个原有颜色，减到 COARSE_MAX 种以内再细并。像素画缩完一般几千种以内，不走这一步，结果不变
        cols, inv, cnt = coarse_colors(cols, inv.reshape(-1), cnt)
        if len(cols) <= n:
            a[..., :3][op] = cols[inv]
            return a
    order = np.argsort(-cnt, kind='stable')
    cols, cnt = cols[order], cnt[order]
    inv = np.argsort(order)[inv.reshape(-1)]
    lab = look.srgb_to_lab(cols.astype(np.uint8)).astype(np.float64)
    t = 2.0
    while True:
        kept, to = [], np.empty(len(cols), int)
        for i in range(len(cols)):
            if kept:
                d = np.sqrt(((lab[kept] - lab[i]) ** 2).sum(-1))
                j = int(d.argmin())
                if d[j] < t:
                    to[i] = kept[j]
                    continue
            to[i] = i
            kept.append(i)
        if len(kept) <= n:
            break
        t *= 1.25
    a[..., :3][op] = cols[to][inv]
    return a


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('look')
    ap.add_argument('src')
    ap.add_argument('out')
    ap.add_argument('--colors', type=int, default=16)
    ap.add_argument('--long', type=int, default=1024)
    ap.add_argument('--cell', type=int, default=0)
    ap.add_argument('--cut-bg', type=float, default=0, help='去掉纯色背景：和背景色差多少（Lab ΔE）以内算背景，20 起步；0 = 不去')
    a = ap.parse_args()
    CUT['tol'] = a.cut_bg
    look = load_look(a.look)
    if a.cell > 1:
        return fixed_cell(look, a)
    tmp = tempfile.mkdtemp(prefix='pixel-')
    try:
        # 图很大（超过 MAX_PX）：先按整数倍最近邻缩小再找格子。最近邻只取原有像素、不造新颜色；像素画的格子跟着变小
        # （8 像素一格缩 2 倍是 4 像素一格，不整除的 look.py 按小数格找），报的 cell 再乘回原图的。不缩的话 4096×4096 的杂乱图要三分钟，转像素超时
        src, shrink = a.src, 1
        with Image.open(a.src) as im0:
            w0, h0 = im0.size
            if w0 * h0 > MAX_PX:
                shrink = math.ceil(math.sqrt(w0 * h0 / MAX_PX))
                src = os.path.join(tmp, 'shrunk.png')
                im0.convert('RGBA').resize((w0 // shrink, h0 // shrink), Image.NEAREST).save(src)
        log = io.StringIO()
        with contextlib.redirect_stdout(log):
            look.main(['pixel', src, '--out', tmp, '--snap', '--colors', str(a.colors)])
        snapped = os.path.join(tmp, 'snapped.png')
        if not os.path.exists(snapped):
            raise SystemExit('look.py 没写出 snapped.png：' + (log.getvalue().strip().splitlines() or ['没说原因'])[-1])
        with open(os.path.join(tmp, 'report.json'), encoding='utf-8') as f:
            rep = json.load(f)
        im = clear_alpha(Image.open(snapped).convert('RGBA'))
        w, h = im.size
        z = max(1, a.long // max(w, h))
        big = im.resize((w * z, h * z), Image.NEAREST)
        # 全不透明就存 RGB：小一点，也和别的出图一样
        if im.getchannel('A').getextrema()[0] == 255:
            big = big.convert('RGB')
        big.save(a.out, optimize=True)
        g = rep.get('grid', {})
        cell = g.get('fractional', [g.get('scale_x', 1)])[0]
        # 一格一像素、没找到格子：只并了颜色，不是像素画（页面提示改用「按 8 像素一格」）
        nogrid = cell == 1 and 'fractional' not in g
        print(json.dumps({'native': [w, h], 'scale': z, 'colors': rep.get('snap', {}).get('colors'),
                          'uncertain': bool(g.get('uncertain')), 'cell': cell if nogrid else round(cell * shrink, 2),
                          'nogrid': nogrid, **({'shrink': shrink} if shrink > 1 else {}), **cut_json()}))
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def block_pick(arr, c, w, h):
    """每 c×c 一块取一个原有的像素（离这块各通道中位数最近的那个），不取平均：
    取平均会在边缘造出原图没有的过渡色（黑外套和深青灰背景之间的灰），它们像桥一样把深蓝内搭和背景连起来，并色时一串并掉。"""
    import numpy as np
    B = arr[:h * c, :w * c].astype(np.int32).reshape(h, c, w, c, 4).transpose(0, 2, 1, 3, 4).reshape(h, w, c * c, 4)
    med = np.median(B, axis=2)
    idx = np.abs(B - med[:, :, None]).sum(-1).argmin(-1)
    return np.take_along_axis(B, idx[:, :, None, None], 2)[:, :, 0].astype(np.uint8)


def fixed_cell(look, a):
    if not hasattr(look, 'merge_palette'):
        raise SystemExit('这个 look.py 没有 merge_palette（版本太旧）：' + a.look)
    import numpy as np
    im = Image.open(a.src).convert('RGBA')
    w, h = im.size[0] // a.cell, im.size[1] // a.cell
    if w < 2 or h < 2:
        raise SystemExit(f'图太小，按 {a.cell} 像素一格只剩 {w}×{h} 格')
    small = block_pick(np.asarray(im), a.cell, w, h)
    out, k = look.merge_palette(small, a.colors, 10.0)
    snap = clear_alpha(Image.fromarray(out, 'RGBA'))
    z = max(1, a.long // max(w, h))
    big = snap.resize((w * z, h * z), Image.NEAREST)
    if snap.getchannel('A').getextrema()[0] == 255:
        big = big.convert('RGB')
    big.save(a.out, optimize=True)
    print(json.dumps({'native': [w, h], 'scale': z, 'colors': k, 'uncertain': False, 'cell': a.cell, 'fixed': True, **cut_json()}))


def clear_alpha(im):
    """全透明的格子颜色清成 0：不留背景色（Aseprite 里看着干净，文件也小）"""
    import numpy as np
    a = np.asarray(im).copy()
    a[a[..., 3] == 0] = 0
    return Image.fromarray(a, 'RGBA')


def cut_json():
    r = CUT['result']
    if not CUT['tol'] or r is None:
        return {}
    return {'bg': r}


if __name__ == '__main__':
    main()
