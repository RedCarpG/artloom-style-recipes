// 后台端口起不来时给用户看的话（server.mjs 的 server.on('error')）。tools/start.ps1 把 stderr 写进 app\server-error.log，
// 没起来就把这段原样弹窗，所以只写人话，不带堆栈。纯函数，测试直接比文案（EACCES 在 CI 上造不出来）。
//
// 为什么默认端口是 17567：Windows 的 Hyper-V、WSL、Docker（winnat 服务）会在「临时端口范围」里成段预留端口，
// 有的电脑临时范围从 1024 开始（到 15000 左右），以前的 4567 就可能被预留，listen 直接 EACCES。
// Windows 默认的临时范围是 49152 起，17567 在这两种范围之外。

export const DEFAULT_PORT = 17567;
export const DEV_PORT = 17568;

export function listenErrorMessage(err, port, platform = process.platform) {
  const win = platform === 'win32';
  const code = err?.code;
  if (code === 'EACCES' && win) {
    return [
      `ArtLoom 无法启动：端口 ${port} 被 Windows 预留了（不是别的程序在用）。`,
      'Hyper-V、WSL、Docker 会成段预留端口。看哪些被预留了：',
      '  netsh int ipv4 show excludedportrange protocol=tcp',
      '',
      '二选一：',
      `1. 换个端口：设环境变量 PORT（比如 ${port === DEFAULT_PORT ? 18567 : DEFAULT_PORT}），再打开 ArtLoom。`,
      `2. 把 ${port} 留给 ArtLoom：用管理员身份打开 PowerShell，依次运行`,
      '  net stop winnat',
      `  netsh int ipv4 add excludedportrange protocol=tcp startport=${port} numberofports=1`,
      '  net start winnat',
    ].join('\n');
  }
  if (code === 'EACCES') {
    return [
      `ArtLoom 无法启动：没有权限用端口 ${port}${port < 1024 ? '（1024 以下的端口要管理员权限）' : ''}。`,
      `换个端口：设环境变量 PORT（比如 ${DEFAULT_PORT}），再打开 ArtLoom。`,
    ].join('\n');
  }
  if (code === 'EADDRINUSE') {
    return [
      `ArtLoom 无法启动：端口 ${port} 被其他程序占用。`,
      '看是谁在用：',
      win ? `  Get-NetTCPConnection -State Listen -LocalPort ${port} | ForEach-Object { Get-Process -Id $_.OwningProcess }`
        : `  lsof -i :${port}`,
      '',
      `如果就是 ArtLoom 已经开着，直接打开 http://localhost:${port} 就行；`,
      '不是的话，关掉那个程序，或设环境变量 PORT 换个端口。',
    ].join('\n');
  }
  return `ArtLoom 无法启动：端口 ${port} 用不了（${code || '出错'}：${err?.message || err}）。\n可以设环境变量 PORT 换个端口再试。`;
}
