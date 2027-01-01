// 在系统里打开程序、文件夹：起来了就放手，不等它关。没有这个程序时 spawn 是异步报错的，
// 没人接会让整个后台退出，所以都从这里走，变成一个普通的错误交给页面显示。
import { spawn } from 'node:child_process';
import path from 'node:path';
export function startDetached(cmd, args, what = '程序') {
  return new Promise((resolve, reject) => {
    const c = spawn(cmd, args, { detached: true, stdio: 'ignore' });
    c.once('error', e => reject(new Error(`${what}启动失败：${e.message}`)));
    c.once('spawn', () => { c.unref(); resolve(); });
  });
}
// 文件夹直接打开；文件在资源管理器里选中（别的系统打开它所在的文件夹 dir）
export const showInFolder = (file, dir = '') => process.platform === 'win32' ? startDetached('explorer.exe', dir ? ['/select,', file] : [file], '资源管理器')
  : startDetached(process.platform === 'darwin' ? 'open' : 'xdg-open', [dir || file], '文件管理器');
// Blender 命令行只直接打开 .blend，glTF 要用导入；路径放在 -- 后面当参数，不写进这段 Python。先去掉新场景自带的方块，不然和模型叠在一起
const BLENDER_IMPORT = "import bpy,sys; [bpy.data.objects.remove(o) for o in list(bpy.data.objects) if o.type=='MESH']; bpy.ops.import_scene.gltf(filepath=sys.argv[sys.argv.index('--')+1])";
export const viewerArgs = (app, file) => /^blender(\.exe)?$/i.test(path.basename(app)) ? ['--python-expr', BLENDER_IMPORT, '--', file] : [file];
