'use strict';
/**
 * 生成「编辑器性能补丁包」：只装被改动的 14 个文件 + 一键安装/还原脚本，方便分享给别人。
 *
 * 用法：
 *   node tools/make_patch_pkg.js                 # 从 dist/Kitten4编辑器 读，产物 dist/k4p编辑器补丁/
 *   node tools/make_patch_pkg.js --zip           # 顺便压成 dist/k4p编辑器补丁.zip
 *   node tools/make_patch_pkg.js --src=路径       # 换源目录（默认 dist/Kitten4编辑器）
 *
 * 包里只会有：
 *   - 打过补丁的原有文件（同目录存在 *.k4p.bak 的那些）
 *   - 注入的新文件（resources/app/build/k4p-*.js）
 *   - 【优化说明】.txt、安装补丁.bat / 还原补丁.bat（调同目录 ps1，纯 ASCII，避免编码问题）
 *   - files/ 下按原路径排好的 14 个文件
 *
 * 收补丁的人：解压 → 双击「安装补丁.bat」→ 把编辑器 exe 或安装文件夹拖进窗口 → 回车。
 * 装之前会把原文件存成 *.k4p.bak；「还原补丁.bat」从备份还原并删掉新增文件。
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const args = process.argv.slice(2);
const opt = { zip: false, src: path.join(__dirname, '..', 'dist', 'Kitten4编辑器') };
for (const a of args) {
  if (a === '--zip') opt.zip = true;
  else if (a.startsWith('--src=')) opt.src = a.slice(6);
}

const OUT = path.join(__dirname, '..', 'dist', 'k4p编辑器补丁');

function walk(dir, base, out) {
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    if (st.isDirectory()) walk(p, base, out);
    else out.push(path.relative(base, p));
  }
  return out;
}

/** 找被改过的原有文件（有 .k4p.bak 兄弟）和注入的新文件 */
function collectPatched(src) {
  const res = [];
  if (!fs.existsSync(src)) throw new Error('找不到源目录：' + src);
  for (const rel of walk(src, src, [])) {
    if (/\.k4p\.bak$/.test(rel)) continue;
    const abs = path.join(src, rel);
    const bak = abs + '.k4p.bak';
    const relPosix = rel.split(path.sep).join('/');
    const injected = /^resources\/app\/build\/k4p-[^/]+\.js$/.test(relPosix);
    if (fs.existsSync(bak) || injected) res.push({ rel: relPosix, abs, injected });
  }
  res.sort((a, b) => a.rel.localeCompare(b.rel));
  return res;
}

function writeText(file, text, bom) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, (bom ? '\uFEFF' : '') + text, 'utf8');
}

const PS_COMMON = `
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$filesRoot = Join-Path $root 'files'

function Stop-Pkg([string]$msg, [int]$code) {
  Write-Host ''
  Write-Host $msg
  Write-Host ''
  try { [void](Read-Host '按回车键关闭') } catch { }
  exit $code
}

# 目标目录：拖进来的可以是 exe / 安装文件夹 / resources\\app 本身；也可以直接回车后粘贴路径
function Resolve-Target([string]$t) {
  $t = $t.Trim().Trim('"').Trim("'")
  if (-not (Test-Path -LiteralPath $t)) { Stop-Pkg ('找不到：' + $t) 1 }
  if ((Get-Item -LiteralPath $t).PSIsContainer -eq $false) { $t = Split-Path -Parent $t }
  if ((Split-Path -Leaf $t) -eq 'app' -and (Test-Path -LiteralPath (Join-Path $t 'build\\index.html'))) {
    $t = Split-Path -Parent (Split-Path -Parent $t)
  }
  $t = $t.TrimEnd('\\')
  if (-not (Test-Path -LiteralPath (Join-Path $t 'resources\\app\\build'))) {
    Stop-Pkg '这里不像编辑器安装目录：没找到 resources\\app\\build。请拖「源码编辑器4.0.exe」或它所在的文件夹。' 1
  }
  return $t
}

# 新增的注入文件（没有备份 → 还原时直接删）；其余是替换官方原文件（还原时要用 .k4p.bak 盖回）
function Test-Injected([string]$rel) {
  return ($rel -match '^resources\\\\app\\\\build\\\\k4p-[^\\\\]+\\.js$')
}
`;

const APPLY_PS = `# Kitten4 编辑器性能补丁 —— 安装
param([string]$Target = '')
${PS_COMMON}
Write-Host 'Kitten4 编辑器性能补丁（安装）'
Write-Host '------------------------------'

if (-not $Target) {
  Write-Host '把「源码编辑器4.0.exe」或编辑器安装文件夹拖进本窗口，然后按回车：'
  $Target = Read-Host '路径'
}
$Target = Resolve-Target $Target

# 版本核对：补丁是按 4.11.20 的产物名做的，换版本就对不上
$pkgBundleDir = Join-Path $filesRoot 'resources\\app\\build'
foreach ($b in @(Get-ChildItem -LiteralPath $pkgBundleDir -Filter 'kitten.*.js' -File)) {
  if (-not (Test-Path -LiteralPath (Join-Path $Target ('resources\\app\\build\\' + $b.Name)))) {
    Stop-Pkg ('编辑器版本和补丁不一致：找不到 ' + $b.Name + '。这个补丁只适用于 4.11.20。') 1
  }
}

try {
  $n = 0
  foreach ($f in @(Get-ChildItem -LiteralPath $filesRoot -Recurse -File)) {
    $rel = $f.FullName.Substring($filesRoot.Length + 1)
    $dst = Join-Path $Target $rel
    $dir = Split-Path -Parent $dst
    if (-not (Test-Path -LiteralPath $dir)) { [void](New-Item -ItemType Directory -Path $dir) }
    $bak = $dst + '.k4p.bak'
    if (-not (Test-Injected $rel)) {
      if ((Test-Path -LiteralPath $dst) -and -not (Test-Path -LiteralPath $bak)) {
        Copy-Item -LiteralPath $dst -Destination $bak -Force
      }
    }
    Copy-Item -LiteralPath $f.FullName -Destination $dst -Force
    $n++
    Write-Host ('  已写入 ' + $rel)
  }
} catch {
  Stop-Pkg ('写入失败：' + $_.Exception.Message + '。请先关掉编辑器再重试。') 1
}
Stop-Pkg ('装好了（' + $n + ' 个文件）。正常双击编辑器即可；想还原就运行「还原补丁.bat」。') 0
`;

const RESTORE_PS = `# Kitten4 编辑器性能补丁 —— 还原
param([string]$Target = '')
${PS_COMMON}
Write-Host 'Kitten4 编辑器性能补丁（还原）'
Write-Host '------------------------------'

if (-not $Target) {
  Write-Host '把「源码编辑器4.0.exe」或编辑器安装文件夹拖进本窗口，然后按回车：'
  $Target = Read-Host '路径'
}
$Target = Resolve-Target $Target

try {
  $n = 0
  foreach ($f in @(Get-ChildItem -LiteralPath $filesRoot -Recurse -File)) {
    $rel = $f.FullName.Substring($filesRoot.Length + 1)
    $dst = Join-Path $Target $rel
    $bak = $dst + '.k4p.bak'
    if (Test-Injected $rel) {
      if (Test-Path -LiteralPath $dst) { Remove-Item -LiteralPath $dst -Force; $n++; Write-Host ('  已删除 ' + $rel) }
      if (Test-Path -LiteralPath $bak) { Remove-Item -LiteralPath $bak -Force }
    } elseif (Test-Path -LiteralPath $bak) {
      Copy-Item -LiteralPath $bak -Destination $dst -Force
      Remove-Item -LiteralPath $bak -Force
      $n++
      Write-Host ('  已还原 ' + $rel)
    } else {
      Write-Host ('  跳过 ' + $rel + '（本来就没打过补丁）')
    }
  }
} catch {
  Stop-Pkg ('还原失败：' + $_.Exception.Message + '。请先关掉编辑器再重试。') 1
}
Stop-Pkg ('还原好了（' + $n + ' 个文件）。') 0
`;

const BAT_APPLY = `@echo off\r\nsetlocal\r\ncd /d "%~dp0"\r\npowershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0apply.ps1" -Target "%~1"\r\n`;
const BAT_RESTORE = `@echo off\r\nsetlocal\r\ncd /d "%~dp0"\r\npowershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0restore.ps1" -Target "%~1"\r\n`;

function main() {
  const files = collectPatched(opt.src);
  if (!files.length) throw new Error('没有找到任何已打补丁的文件（是不是还没跑 patch_editor.js？）');

  fs.rmSync(OUT, { recursive: true, force: true });
  const filesDir = path.join(OUT, 'files');
  for (const f of files) {
    const dst = path.join(filesDir, f.rel.split('/').join(path.sep));
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(f.abs, dst);
  }
  writeText(path.join(OUT, 'apply.ps1'), APPLY_PS, true);
  writeText(path.join(OUT, 'restore.ps1'), RESTORE_PS, true);
  fs.writeFileSync(path.join(OUT, '安装补丁.bat'), BAT_APPLY, 'latin1');
  fs.writeFileSync(path.join(OUT, '还原补丁.bat'), BAT_RESTORE, 'latin1');

  // 附上面向使用者的说明（dist 目录里那份），以及本包自己的说明
  const guide = path.join(opt.src, '【优化说明】.txt');
  if (fs.existsSync(guide)) fs.copyFileSync(guide, path.join(OUT, '【优化说明】.txt'));

  const listLines = files.map((f) => '    ' + f.rel.split('/').join('\\') + (f.injected ? '   （新增）' : '')).join('\n');
  const bytes = files.reduce((s, f) => s + fs.statSync(f.abs).size, 0);
  const doc = [
    'Kitten4 编辑器 性能补丁（只含被改动的文件，约 ' + (bytes / 1024 / 1024).toFixed(1) + ' MB）',
    '==========================================================',
    '',
    '适用版本',
    '  官方桌面编辑器「源码编辑器 4.0」4.11.20（Windows x64）。',
    '  别的版本文件对不上，安装脚本会直接提示并停下。',
    '',
    '给谁用',
    '  给已经装过官方编辑器的人：不用传 240 MB 的整份副本，只要这几个被改过的文件。',
    '',
    '怎么装（收补丁的人照做）',
    '  1. 先关掉正在运行的编辑器。',
    '  2. 把压缩包整个解压出来（不要只把 bat 拖进解压软件里点）。',
    '  3. 双击「安装补丁.bat」。',
    '     按提示把「源码编辑器4.0.exe」或它的安装文件夹拖进黑窗口，按回车。',
    '     （也可以直接回车后粘贴路径，例如 C:\\Program Files\\kitten4-desktop）',
    '  4. 窗口显示「装好了」后，正常双击编辑器图标启动即可。',
    '',
    '  安装脚本会先备份官方原文件（*.k4p.bak），再覆盖下面这些文件：',
    listLines,
    '',
    '不想用了',
    '  双击「还原补丁.bat」，同样把编辑器拖进去：从 .k4p.bak 还原，并删掉新增的 10 个文件。',
    '',
    '不想跑脚本（手动装）',
    '  把 files 里的 build、main 两个文件夹，拖到「编辑器目录\\resources\\app\\」里，',
    '  提示覆盖时选「是」。手动装没有 .k4p.bak 备份，想还原需重新安装官方编辑器。',
    '',
    '注意',
    '  · 和官方安装版共用同一份工程数据（%APPDATA%\\electron_for_kitten4），作品不会丢。',
    '  · 改了什么、每项怎么关：见同目录的【优化说明】.txt。',
    ''
  ].join('\r\n');
  writeText(path.join(OUT, '说明.txt'), doc, true);

  console.log('补丁包：' + OUT);
  console.log('文件（' + files.length + ' 个，' + (bytes / 1024 / 1024).toFixed(2) + ' MB）：');
  for (const f of files) console.log('  ' + (f.injected ? '+ ' : 'M ') + f.rel);

  if (opt.zip) {
    const zipPath = OUT + '.zip';
    try { fs.rmSync(zipPath, { force: true }); } catch (_) {}
    // 优先用 Python 打包：中文文件名会带上 UTF-8 标记（第 11 位），
    // Windows 资源管理器解压才不乱码；旧版 Compress-Archive 不带这个标记。
    const py = [
      'import sys, os, zipfile',
      'root, out = sys.argv[1], sys.argv[2]',
      'base = os.path.dirname(root)',
      'with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:',
      '    for dp, dn, fn in os.walk(root):',
      '        dn.sort(); fn.sort()',
      '        for f in fn:',
      '            p = os.path.join(dp, f)',
      '            z.write(p, os.path.relpath(p, base))'
    ].join('\n');
    const r = spawnSync('python', ['-c', py, OUT, zipPath], { encoding: 'utf8' });
    if (r.status === 0 && fs.existsSync(zipPath)) {
      console.log('压缩包：' + zipPath + '（' + (fs.statSync(zipPath).size / 1024 / 1024).toFixed(2) + ' MB）');
    } else {
      console.log('用 Python 压缩失败（' + ((r.stderr || r.error || '') + '').trim() + '），可用 PowerShell 手动压缩：');
      console.log('  Compress-Archive -LiteralPath "' + OUT + '" -DestinationPath "' + zipPath + '" -Force');
    }
  }
}

try { main(); } catch (e) { console.error(e.message); process.exit(1); }
