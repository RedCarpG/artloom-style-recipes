# 在 ArtLoom 旁边开一个在线工具的网页窗口（ArtLoom 后台 POST /api/open-site 调用）：用 Edge 应用窗口（--app），和 ArtLoom 同一份 Edge 资料。
# Edge 已经开着时不认 --window-position / --window-size，所以开好以后用 Win32 自己摆：
#   ArtLoom 窗口（调用时的前台窗口，就是刚点按钮的那个；不是的话找标题带「ArtLoom」的）右边或左边空着就放那；没地方就 ArtLoom 占左半屏、新窗口占右半屏。
# 输出一行 JSON：{ placed, how, hwnd, pid }。hwnd、pid 是新窗口的句柄和进程号：ArtLoom 后台（app/site-windows.mjs）记着，菜单里「刷新」用 app/site-window.ps1 找回这个窗口。
param([Parameter(Mandatory)][string]$Browser, [Parameter(Mandatory)][string]$Url)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text;
public static class W {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  public static string Title(IntPtr h) { var s = new StringBuilder(512); GetWindowText(h, s, 512); return s.ToString(); }
  // 某个进程名的可见顶层窗口（没有 owner 的）
  public static List<IntPtr> Tops(HashSet<uint> pids) {
    var list = new List<IntPtr>();
    EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p);
      if (pids.Contains(p) && IsWindowVisible(h) && GetWindow(h, 4) == IntPtr.Zero && Title(h).Length > 0) list.Add(h); return true; }, IntPtr.Zero);
    return list;
  }
}
'@
[void][W]::SetProcessDpiAwarenessContext([IntPtr]-4)  # 按显示器缩放感知：坐标都是真实像素

$name = [IO.Path]::GetFileNameWithoutExtension($Browser)
function Get-Pids { $s = New-Object 'System.Collections.Generic.HashSet[uint32]'; Get-Process -Name $name -ErrorAction SilentlyContinue | ForEach-Object { [void]$s.Add([uint32]$_.Id) }; return ,$s }
function Get-Tops { return [W]::Tops((Get-Pids)) }

# ArtLoom 窗口：前台窗口是这个浏览器的、标题带「ArtLoom」才算（以前的标题「画风配方簿」也认，没重启前开着的旧窗口还是它）；否则不动它，新窗口按主屏幕摆
function Test-RecipeTitle($t) { $t -like '*画风配方簿*' -or $t -like '*ArtLoom*' }
$fg = [W]::GetForegroundWindow()
$fgPid = [uint32]0; [void][W]::GetWindowThreadProcessId($fg, [ref]$fgPid)
$recipe = if ((Get-Pids).Contains($fgPid) -and (Test-RecipeTitle ([W]::Title($fg)))) { $fg } else { [IntPtr]::Zero }
# 前台不是（比如点完按钮焦点被别的程序抢了）：找一个标题带「ArtLoom」的窗口
if ($recipe -eq [IntPtr]::Zero) { $recipe = @(Get-Tops | Where-Object { Test-RecipeTitle ([W]::Title($_)) }) | Select-Object -First 1; if (-not $recipe) { $recipe = [IntPtr]::Zero } }

$before = @(Get-Tops)
Start-Process $Browser -ArgumentList "--app=$Url"
$new = [IntPtr]::Zero
for ($i = 0; $i -lt 100 -and $new -eq [IntPtr]::Zero; $i++) {
  Start-Sleep -Milliseconds 100
  $new = @(Get-Tops | Where-Object { $before -notcontains $_ }) | Select-Object -First 1
  if (-not $new) { $new = [IntPtr]::Zero }
}
if ($new -eq [IntPtr]::Zero) { '{"placed":false,"how":"10 秒内没等到新窗口"}'; exit 0 }

$scr = if ($recipe -ne [IntPtr]::Zero) { [Windows.Forms.Screen]::FromHandle($recipe) } else { [Windows.Forms.Screen]::PrimaryScreen }
$wa = $scr.WorkingArea
$MIN = [int](640 * $scr.Bounds.Width / 1920 + 0.5); if ($MIN -lt 640) { $MIN = 640 }
$SWP = 0x0004 -bor 0x0040  # 不改叠放次序 + 显示
function Place($h, $x, $y, $w, $hh) { [void][W]::ShowWindow($h, 9); [void][W]::SetWindowPos($h, [IntPtr]::Zero, $x, $y, $w, $hh, $SWP) }

$how = ''; $to = $null
if ($recipe -ne [IntPtr]::Zero -and -not [W]::IsZoomed($recipe)) {
  $r = New-Object W+RECT; [void][W]::GetWindowRect($recipe, [ref]$r)
  $right = $wa.Right - $r.R; $left = $r.L - $wa.Left
  if ($right -ge $MIN) { $to = @($r.R, $r.T, $right, ($r.B - $r.T)); $how = 'right' }
  elseif ($left -ge $MIN) { $to = @($wa.Left, $r.T, $left, ($r.B - $r.T)); $how = 'left' }
}
if (-not $how) {
  $half = [int]($wa.Width / 2)
  if ($recipe -ne [IntPtr]::Zero) { Place $recipe $wa.Left $wa.Top $half $wa.Height }
  $to = @(($wa.Left + $half), $wa.Top, ($wa.Width - $half), $wa.Height)
  $how = 'halves'
}
Place $new $to[0] $to[1] $to[2] $to[3]
# Edge 刚开出的窗口有时会自己再挪一下：过一会儿再摆一次
Start-Sleep -Milliseconds 600
Place $new $to[0] $to[1] $to[2] $to[3]
$newPid = [uint32]0; [void][W]::GetWindowThreadProcessId($new, [ref]$newPid)
'{"placed":true,"how":"' + $how + '","hwnd":' + $new.ToInt64() + ',"pid":' + $newPid + '}'
