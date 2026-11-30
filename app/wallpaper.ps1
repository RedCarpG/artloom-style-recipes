# ArtLoom 的桌面壁纸小工具（只在 Windows 上用，由 server.mjs 调用）
#   wallpaper.ps1 info          → 输出 JSON：当前壁纸、是不是幻灯片放映、幻灯片放映用的文件夹
#   wallpaper.ps1 set <图片路径>  → 把这张图设成所有显示器的桌面背景
# 用的是 Windows 自带的 IDesktopWallpaper 接口（和「设置 → 个性化 → 背景」是同一套）
param([string]$Action = 'info', [string]$File = '')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

[ComImport, Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IShellItem {
  void BindToHandler(IntPtr pbc, ref Guid bhid, ref Guid riid, out IntPtr ppv);
  void GetParent(out IShellItem ppsi);
  void GetDisplayName(uint sigdnName, [MarshalAs(UnmanagedType.LPWStr)] out string ppszName);
  void GetAttributes(uint sfgaoMask, out uint psfgaoAttribs);
  void Compare(IShellItem psi, uint hint, out int piOrder);
}

[ComImport, Guid("b63ea76d-1f85-456f-a19c-48159efa858b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IShellItemArray {
  void BindToHandler(IntPtr pbc, ref Guid bhid, ref Guid riid, out IntPtr ppvOut);
  void GetPropertyStore(int flags, ref Guid riid, out IntPtr ppv);
  void GetPropertyDescriptionList(IntPtr keyType, ref Guid riid, out IntPtr ppv);
  void GetAttributes(int attribFlags, uint sfgaoMask, out uint psfgaoAttribs);
  void GetCount(out uint pdwNumItems);
  void GetItemAt(uint dwIndex, out IShellItem ppsi);
  void EnumItems(out IntPtr ppenumShellItems);
}

[StructLayout(LayoutKind.Sequential)]
public struct WpRect { public int Left, Top, Right, Bottom; }

[ComImport, Guid("B92B56A9-8B55-4E14-9A89-0199BBB6F93B"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IDesktopWallpaper {
  void SetWallpaper([MarshalAs(UnmanagedType.LPWStr)] string monitorID, [MarshalAs(UnmanagedType.LPWStr)] string wallpaper);
  [return: MarshalAs(UnmanagedType.LPWStr)] string GetWallpaper([MarshalAs(UnmanagedType.LPWStr)] string monitorID);
  [return: MarshalAs(UnmanagedType.LPWStr)] string GetMonitorDevicePathAt(uint monitorIndex);
  uint GetMonitorDevicePathCount();
  WpRect GetMonitorRECT([MarshalAs(UnmanagedType.LPWStr)] string monitorID);
  void SetBackgroundColor(uint color);
  uint GetBackgroundColor();
  void SetPosition(int position);
  int GetPosition();
  void SetSlideshow(IShellItemArray items);
  IShellItemArray GetSlideshow();
  void SetSlideshowOptions(int options, uint slideshowTick);
  void GetSlideshowOptions(out int options, out uint slideshowTick);
  void AdvanceSlideshow([MarshalAs(UnmanagedType.LPWStr)] string monitorID, int direction);
  int GetStatus();
  void Enable(bool enable);
}

public static class Wallpaper {
  static IDesktopWallpaper Get() {
    return (IDesktopWallpaper)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("C2CF3110-460E-4fc1-B9D0-8A1C0C9CC4BD")));
  }
  // 幻灯片放映用的文件夹（没开幻灯片放映就是空数组）
  public static string[] SlideshowFolders() {
    var list = new System.Collections.Generic.List<string>();
    try {
      var arr = Get().GetSlideshow();
      uint n; arr.GetCount(out n);
      for (uint i = 0; i < n; i++) {
        IShellItem it; arr.GetItemAt(i, out it);
        string p; it.GetDisplayName(0x80058000, out p); // SIGDN_FILESYSPATH
        if (!String.IsNullOrEmpty(p)) list.Add(p);
      }
    } catch { }
    return list.ToArray();
  }
  // 正在幻灯片放映：状态里的 DSS_SLIDESHOW 位（2）
  public static bool IsSlideshow() { try { return (Get().GetStatus() & 2) != 0; } catch { return false; } }
  public static string Current() { try { return Get().GetWallpaper(null); } catch { return ""; } }
  public static void Set(string file) { Get().SetWallpaper(null, file); }
}
'@

function ConvertTo-JsonText($o) { $o | ConvertTo-Json -Compress -Depth 3 }

if ($Action -eq 'set') {
  if (-not (Test-Path -LiteralPath $File)) { throw "找不到图片：$File" }
  [Wallpaper]::Set((Resolve-Path -LiteralPath $File).Path)
  [Console]::Write((ConvertTo-JsonText @{ ok = $true }))
} else {
  $cur = [Wallpaper]::Current()
  if (-not $cur) {
    $reg = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\Wallpapers' -ErrorAction SilentlyContinue
    if ($reg) { $cur = $reg.CurrentWallpaperPath }
  }
  [Console]::Write((ConvertTo-JsonText @{
    current = $cur
    slideshow = [Wallpaper]::IsSlideshow()
    slideshowFolders = @([Wallpaper]::SlideshowFolders())
    pictures = [Environment]::GetFolderPath('MyPictures')
  }))
}
