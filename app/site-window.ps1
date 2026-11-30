# ArtLoom 开过的在线工具窗口（app/open-site.ps1 输出的句柄和进程号，app/site-windows.mjs 记着）：查还在不在、带到前台并刷新。
#   -Action check   -Windows "句柄:进程号,句柄:进程号"  → {"alive":[还开着的句柄]}
#   -Action refresh -Windows "句柄:进程号"              → {"alive":false} 关了；{"alive":true,"focused":true,"refreshed":true} 刷新了；
#                                                          {"alive":true,"focused":false} 没能切到前台（这时不按 F5，免得刷到别的窗口）
# 「还在」= 句柄还是个可见窗口，而且还属于原来那个进程（窗口关了以后句柄可能给了别的窗口）。
param([Parameter(Mandatory)][ValidateSet('check', 'refresh')][string]$Action, [Parameter(Mandatory)][AllowEmptyString()][string]$Windows)
$ErrorActionPreference = 'Stop'
Add-Type @'
using System; using System.Runtime.InteropServices;
public static class SW {
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  public static bool Alive(IntPtr h, uint pid) {
    if (h == IntPtr.Zero || !IsWindow(h) || !IsWindowVisible(h)) return false;
    uint p; GetWindowThreadProcessId(h, out p); return p == pid;
  }
  // 后台进程不能随便抢前台：先挂到现在前台窗口的输入线程上再切（切完就解开）
  public static bool Focus(IntPtr h) {
    if (IsIconic(h)) ShowWindow(h, 9);
    uint fgPid; uint fgThread = GetWindowThreadProcessId(GetForegroundWindow(), out fgPid);
    uint me = GetCurrentThreadId();
    bool attached = fgThread != 0 && fgThread != me && AttachThreadInput(me, fgThread, true);
    try { BringWindowToTop(h); SetForegroundWindow(h); }
    finally { if (attached) AttachThreadInput(me, fgThread, false); }
    for (int i = 0; i < 20; i++) { if (GetForegroundWindow() == h) return true; System.Threading.Thread.Sleep(50); }
    return false;
  }
}
'@

$list = @($Windows -split ',' | Where-Object { $_ -match '^\d+:\d+$' } | ForEach-Object {
  $a = $_ -split ':'; [pscustomobject]@{ Hwnd = [int64]$a[0]; Pid = [uint32]$a[1] }
})
function Test-Alive($w) { return [SW]::Alive([IntPtr]$w.Hwnd, $w.Pid) }

if ($Action -eq 'check') {
  $alive = @($list | Where-Object { Test-Alive $_ } | ForEach-Object { $_.Hwnd })
  '{"alive":[' + ($alive -join ',') + ']}'
  exit 0
}

$w = $list | Select-Object -First 1
if (-not $w -or -not (Test-Alive $w)) { '{"alive":false}'; exit 0 }
$h = [IntPtr]$w.Hwnd
if (-not [SW]::Focus($h)) { '{"alive":true,"focused":false}'; exit 0 }
Start-Sleep -Milliseconds 150
# 按 F5 之前再看一眼前台还是它：不是就不按（按到 ArtLoom 上会把 ArtLoom 刷新掉）
if ([SW]::GetForegroundWindow() -ne $h) { '{"alive":true,"focused":false}'; exit 0 }
[SW]::keybd_event(0x74, 0, 0, [UIntPtr]::Zero)  # F5 按下
[SW]::keybd_event(0x74, 0, 2, [UIntPtr]::Zero)  # F5 松开
'{"alive":true,"focused":true,"refreshed":true}'
