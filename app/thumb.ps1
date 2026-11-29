# 做缩略图（只在 Windows 上用，Windows 自带的 WIC 解码，png/jpg/webp/gif 都行）
#   一张：thumb.ps1 <原图> <缩略图.png> [长边像素]          → 长边缩到 1024（默认），存成 png（保留透明）。「问 Claude」用
#   常驻：thumb.ps1 -Serve                                  → 页面格子里的小图用（PowerShell 启动一次要好几秒，所以常驻、从输入一张张收）
#         短边缩到给定像素，没有透明的存成 jpg（小得多），有透明的存 png；一张坏了不影响别的
param([string]$Src, [string]$Dst, [int]$Max = 1024, [switch]$Serve)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationCore

function Read-Frame([string]$p) {
  $fs = [IO.File]::OpenRead($p)
  try {
    $dec = [Windows.Media.Imaging.BitmapDecoder]::Create($fs, [Windows.Media.Imaging.BitmapCreateOptions]::None, [Windows.Media.Imaging.BitmapCacheOption]::OnLoad)
    return $dec.Frames[0]
  } finally { $fs.Close() }
}
function Save-Bitmap($bmp, $enc, [string]$out) {
  $enc.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($bmp))
  [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($out)) | Out-Null
  $tmp = "$out.tmp"
  $o = [IO.File]::Create($tmp)
  try { $enc.Save($o) } finally { $o.Close() }
  Move-Item -LiteralPath $tmp -Destination $out -Force
}
function Scale-Frame($f, [double]$s) {
  if ($s -ge 1.0) { return $f }
  return New-Object Windows.Media.Imaging.TransformedBitmap($f, (New-Object Windows.Media.ScaleTransform($s, $s)))
}

function Make-GridThumb([string]$src, [string]$dst, [int]$short) {
  $f = Read-Frame $src
  $t = Scale-Frame $f ([Math]::Min(1.0, $short / [Math]::Min($f.PixelWidth, $f.PixelHeight)))
  $alpha = $f.Format.ToString() -match '^(P?[bB]gra|P?[rR]gba|Indexed)'
  if ($alpha) { $enc = New-Object Windows.Media.Imaging.PngBitmapEncoder }
  else { $enc = New-Object Windows.Media.Imaging.JpegBitmapEncoder; $enc.QualityLevel = 85 }
  Save-Bitmap $t $enc $dst
}

if ($Serve) {
  # 常驻：一行一张，「编号<TAB>原图 base64<TAB>缩略图 base64<TAB>短边」（路径用 UTF-8 的 base64，免得中文变乱码）
  # 每张做完回一行「ok<TAB>编号」或「fail<TAB>编号」；输入关掉就退出
  $b64 = { param($x) [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($x)) }
  while ($null -ne ($line = [Console]::In.ReadLine())) {
    $parts = $line -split "`t"
    if ($parts.Count -lt 4) { continue }
    try { Make-GridThumb (& $b64 $parts[1]) (& $b64 $parts[2]) ([int]$parts[3]); [Console]::Out.WriteLine("ok`t" + $parts[0]) }
    catch { [Console]::Out.WriteLine("fail`t" + $parts[0]) }
    [Console]::Out.Flush()
  }
  exit 0
}

$f = Read-Frame $Src
$t = Scale-Frame $f ([Math]::Min(1.0, $Max / [Math]::Max($f.PixelWidth, $f.PixelHeight)))
Save-Bitmap $t (New-Object Windows.Media.Imaging.PngBitmapEncoder) $Dst
