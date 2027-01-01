# 某种文件（-Ext .glb）有没有还能用的系统默认程序：输出 ok / none。app/external-app.mjs 在交给系统打开之前问，只读，不改任何关联。
# 不能只看 ProgId、AppID：应用商店的应用卸载后，这两项仍然查得到，打开时 Windows 弹「Invalid value for registry」；要再看包还在不在。
param([Parameter(Mandatory)][string]$Ext)
$ErrorActionPreference = 'Stop'
Add-Type @'
using System; using System.Runtime.InteropServices; using System.Text;
public static class Assoc {
  [DllImport("shlwapi.dll", CharSet = CharSet.Unicode)] static extern int AssocQueryStringW(int flags, int str, string assoc, string extra, StringBuilder o, ref uint n);
  public static string Get(int str, string ext) { uint n = 2048; var b = new StringBuilder((int)n); return AssocQueryStringW(0, str, ext, null, b, ref n) == 0 ? b.ToString() : ""; }
}
'@
$prog = [Assoc]::Get(20, $Ext)
if (-not $prog -or $prog -eq 'Unknown') { 'none'; exit }
if ($prog -like 'AppX*') {
  $family = ([Assoc]::Get(21, $Ext) -split '!')[0]
  if (-not $family -or (Get-AppxPackage | Where-Object PackageFamilyName -eq $family)) { 'ok' } else { 'none' }
  exit
}
$exe = [Assoc]::Get(2, $Ext)
if ($exe -and (Test-Path -LiteralPath $exe)) { 'ok' } else { 'none' }
