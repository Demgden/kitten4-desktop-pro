'use strict';
/**
 * 工作流测试工具：一条命令跑完「静态检查 + 官方备份重打比对 + 行为回归」。
 *
 * 用法：
 *   node tools/test_editor.js                 # 全部（静态 + 重打比对 + 行为回归）
 *   node tools/test_editor.js --static        # 只做静态检查 + 官方备份重打比对（不启动编辑器，几秒）
 *   node tools/test_editor.js --only=vsel_list,vsel_var   # 只跑指定行为用例
 *   node tools/test_editor.js --no-sync       # 不同步 _tmp/k4probe 的 resources/app（沿用已有副本）
 *   node tools/test_editor.js --target=自定义目录
 *
 * 行为回归需要本地有：_probe/ed.js、_probe/var3.bcm4、_probe/chipmunk2d.bcm4 等（均不入库）。
 * 测试副本默认放在 _tmp/k4probe（改 package.json name 避免和运行中的 dist / 安装版抢单实例锁），
 * 每次运行默认把目标目录的 resources/app 同步过去。行为探针脚本由本工具生成到 _tmp/ 下。
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const args = process.argv.slice(2);
const opt = {
  target: path.join(ROOT, 'dist', 'Kitten4编辑器'),
  staticOnly: false,
  sync: true,
  only: null,
  probeExe: '',
};
for (const a of args) {
  if (a === '--static' || a === '--static-only') opt.staticOnly = true;
  else if (a === '--no-sync') opt.sync = false;
  else if (a.startsWith('--target=')) opt.target = path.resolve(a.slice(9));
  else if (a.startsWith('--only=')) opt.only = a.slice(7).split(',').map((x) => x.trim()).filter(Boolean);
  else if (a.startsWith('--exe=')) opt.probeExe = a.slice(6);
}

const results = [];
function record(name, ok, detail) {
  results.push({ name, ok, detail: detail || '' });
  console.log((ok ? '  PASS ' : '  FAIL ') + name + (detail ? '  — ' + detail : ''));
}

function rm_rf(p) {
  let st;
  try { st = fs.lstatSync(p); } catch (e) { return; }
  if (st.isDirectory()) {
    for (const n of fs.readdirSync(p)) rm_rf(path.join(p, n));
    try { fs.rmdirSync(p); } catch (e) {}
  } else {
    try { fs.unlinkSync(p); } catch (e) {}
  }
}

function copy_dir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const n of fs.readdirSync(src)) {
    const a = path.join(src, n);
    const b = path.join(dst, n);
    const st = fs.lstatSync(a);
    if (st.isDirectory()) copy_dir(a, b);
    else if (st.isSymbolicLink()) { try { fs.symlinkSync(fs.readlinkSync(a), b); } catch (e) {} }
    else fs.copyFileSync(a, b);
  }
}

// 打补丁只涉及 resources/app/main 与 build 里的 js/html 和 package.json，静态验证不用整份拷 221MB 资源
function copy_patch_tree(srcApp, dstApp) {
  fs.mkdirSync(path.join(dstApp, 'main'), { recursive: true });
  fs.mkdirSync(path.join(dstApp, 'build'), { recursive: true });
  if (fs.existsSync(path.join(srcApp, 'package.json'))) fs.copyFileSync(path.join(srcApp, 'package.json'), path.join(dstApp, 'package.json'));
  copy_dir(path.join(srcApp, 'main'), path.join(dstApp, 'main'));
  for (const n of fs.readdirSync(path.join(srcApp, 'build'))) {
    if (/\.(js|html)$/i.test(n)) fs.copyFileSync(path.join(srcApp, 'build', n), path.join(dstApp, 'build', n));
  }
}

function walk(dir, base, out) {
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    if (st.isDirectory()) walk(p, base, out);
    else out.push(path.relative(base, p).split(path.sep).join('/'));
  }
  return out;
}

function findBundle(root) {
  const dir = path.join(root, 'resources', 'app', 'build');
  return fs.readdirSync(dir).find((x) => /^kitten\.[0-9a-f]+\.js$/.test(x)) || '';
}

function patchedFiles(root) {
  const app = path.join(root, 'resources', 'app');
  const out = [];
  for (const rel of walk(app, app, [])) {
    if (/\.k4p\.bak$/.test(rel)) continue;
    const abs = path.join(app, rel);
    if (fs.existsSync(abs + '.k4p.bak') || /^build\/k4p-[^/]+\.js$/.test(rel)) out.push(rel);
  }
  return out.sort();
}

function runNode(script, extraArgs, cwd) {
  const r = spawnSync(process.execPath, [script, ...(extraArgs || [])], {
    cwd: cwd || ROOT,
    encoding: 'utf8',
    timeout: 180000,
  });
  return { status: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

function check_static() {
  console.log('\n[1/4] 静态检查 patch_editor --check');
  const target = opt.target;
  if (!fs.existsSync(path.join(target, 'resources', 'app', 'build'))) {
    record('static.target', false, '目标目录缺 resources/app/build：' + target);
    return false;
  }
  const chk = runNode(path.join(ROOT, 'tools', 'patch_editor.js'), ['--check', '--target=' + target]);
  const fails = chk.out.split(/\r?\n/).filter((l) => /FAIL/.test(l));
  record('static.patch-check', chk.status === 0 && fails.length === 0, fails.length ? fails.slice(0, 4).join(' | ') : '0 FAIL');
  const list = patchedFiles(target);
  const bundle = findBundle(target);
  record('static.bundle', !!bundle, bundle || '找不到 kitten.<hash>.js');
  record('static.patched-files', list.length > 0, list.length + ' 个改动/注入文件');

  console.log('\n[2/4] 官方备份重打比对（_tmp/k4chk）');
  const appSrc = path.join(target, 'resources', 'app');
  const chkRoot = path.join(ROOT, '_tmp', 'k4chk');
  const chkApp = path.join(chkRoot, 'resources', 'app');
  rm_rf(chkRoot);
  fs.mkdirSync(path.join(chkRoot, 'resources'), { recursive: true });
  copy_patch_tree(appSrc, chkApp);
  // 还原所有 .k4p.bak 并删掉注入文件，得到「未打补丁」目录
  for (const rel of walk(chkApp, chkApp, [])) {
    const abs = path.join(chkApp, rel);
    if (/\.k4p\.bak$/.test(rel)) {
      fs.copyFileSync(abs, abs.slice(0, -'.k4p.bak'.length));
      fs.unlinkSync(abs);
    } else if (/^build\/k4p-[^/]+\.js$/.test(rel)) {
      fs.unlinkSync(abs);
    }
  }
  const patched = runNode(path.join(ROOT, 'tools', 'patch_editor.js'), ['--target=' + chkRoot]);
  const pfails = patched.out.split(/\r?\n/).filter((l) => /FAIL/.test(l));
  record('rebuild.patch', patched.status === 0 && pfails.length === 0, pfails.length ? pfails.slice(0, 4).join(' | ') : '0 FAIL');
  const diffs = [];
  const listNow = patchedFiles(chkRoot);
  for (const rel of patchedFiles(target)) {
    const a = path.join(appSrc, rel);
    const b = path.join(chkApp, rel);
    if (!fs.existsSync(b) || !fs.existsSync(a) || fs.readFileSync(a).compare(fs.readFileSync(b)) !== 0) diffs.push(rel);
  }
  const extra = listNow.filter((r) => !patchedFiles(target).includes(r));
  record('rebuild.byte-equal', diffs.length === 0 && extra.length === 0,
    diffs.length ? '与 dist 不同：' + diffs.join(', ') : (extra.length ? '多余文件：' + extra.join(', ') : patchedFiles(target).length + ' 个文件逐字节一致'));

  console.log('\n[3/4] --restore 清理检查（_tmp/k4chk_restore）');
  const rsRoot = path.join(ROOT, '_tmp', 'k4chk_restore');
  const rsApp = path.join(rsRoot, 'resources', 'app');
  rm_rf(rsRoot);
  fs.mkdirSync(path.join(rsRoot, 'resources'), { recursive: true });
  copy_patch_tree(appSrc, rsApp);
  const rs = runNode(path.join(ROOT, 'tools', 'patch_editor.js'), ['--restore', '--target=' + rsRoot]);
  let leftBak = 0, leftInject = 0;
  for (const rel of walk(rsApp, rsApp, [])) {
    if (/\.k4p\.bak$/.test(rel)) leftBak++;
    else if (/^build\/k4p-[^/]+\.js$/.test(rel)) leftInject++;
  }
  record('restore.clean', rs.status === 0 && leftBak === 0 && leftInject === 0, 'leftBak=' + leftBak + ' leftInject=' + leftInject);
  return true;
}

function ensure_probe_copy() {
  const targetApp = path.join(opt.target, 'resources', 'app');
  if (opt.probeExe) {
    if (!fs.existsSync(opt.probeExe)) throw new Error('指定的 --exe 不存在：' + opt.probeExe);
    return opt.probeExe;
  }
  const copy = path.join(ROOT, '_tmp', 'k4probe');
  const exe = path.join(copy, '源码编辑器4.0.exe');
  const dstApp = path.join(copy, 'resources', 'app');
  if (!fs.existsSync(exe)) {
    rm_rf(copy);
    fs.mkdirSync(copy, { recursive: true });
    copy_dir(opt.target, copy);
  } else if (opt.sync) {
    // 只同步补丁会改到的文件（4 个原有 + k4p-*.js + package.json），其它静态资源沿用副本里的
    fs.mkdirSync(dstApp, { recursive: true });
    const rels = patchedFiles(opt.target);
    if (fs.existsSync(path.join(targetApp, 'package.json'))) rels.push('package.json');
    for (const rel of rels) {
      const src = path.join(targetApp, rel);
      const dst = path.join(dstApp, rel);
      if (!fs.existsSync(src)) continue;
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
    }
  }
  const pkg = path.join(dstApp, 'package.json');
  const j = JSON.parse(fs.readFileSync(pkg, 'utf8'));
  if (j.name !== 'electron_for_kitten4_probe') {
    j.name = 'electron_for_kitten4_probe';
    fs.writeFileSync(pkg, JSON.stringify(j, null, 2));
  }
  return exe;
}

function ensure_vsel_work() {
  const src = path.join(ROOT, '_probe', 'var3.bcm4');
  if (!fs.existsSync(src)) throw new Error('缺少本地测试作品 _probe/var3.bcm4');
  const out = path.join(ROOT, '_tmp', '_t_vseltest.bcm4');
  const j = JSON.parse(fs.readFileSync(src, 'utf8'));
  const baseAny = j.variables['71968288-b136-447f-b1df-0489d3839a0d'];
  const baseList = j.variables['cbb80362-a2b1-4953-8b6d-edcbb65ee8f4'];
  const anyNames = ['苹果', '苹果汁', '香蕉', '菠萝', '葡萄', '草莓', '西瓜', '樱桃', '柠檬', '橙子', '芒果', '桃子', '梨子', '李子', '杏子', '枣子', '柿子', '石榴', '火龙果', '猕猴桃', '哈密瓜', '柚子', '橘子', '蓝莓', '树莓', '杨梅', '枇杷', '荔枝', 'apple', 'Apple2', 'ABC', 'number1', 'number10', 'number2', '测试变量', '分数', '生命值', '速度', '方向', '时间', '帧率', '关卡'];
  const listNames = ['苹果列表', '敌人列表', '子弹列表', '得分列表', '道具列表', '地图列表', '怪物列表', '玩家列表', 'Boss列表', '队伍列表', '波纹列表', '列表1', '列表10', '列表2', 'apple_list', 'ABC_list', 'queue', 'stack', '待办列表', '好友列表', '收藏列表', '云列表'];
  const uuid = (n) => '22222222-2222-4222-8222-' + n.toString(16).padStart(12, '0');
  const anyIds = [], listIds = [];
  anyNames.forEach((name, i) => {
    const id = uuid(i + 1);
    anyIds.push({ id, name });
    j.variables[id] = Object.assign({}, baseAny, { id, name });
  });
  listNames.forEach((name, i) => {
    const id = uuid(1000 + i);
    listIds.push({ id, name });
    j.variables[id] = Object.assign({}, baseList, { id, name, value: [] });
  });
  const weave = (arr) => {
    const r = [];
    for (let i = arr.length - 1; i >= 0; i -= 2) r.push(arr[i]);
    for (let i = arr.length - 2; i >= 0; i -= 2) r.push(arr[i]);
    return r;
  };
  const order = ['71968288-b136-447f-b1df-0489d3839a0d', 'cbb80362-a2b1-4953-8b6d-edcbb65ee8f4'];
  weave(anyIds).forEach((x) => order.push(x.id));
  weave(listIds).forEach((x) => order.push(x.id));
  j.variable_order = order;
  const a = Object.values(j.theatre.actors)[0];
  const bd = a.block_data_json;
  const lid = 'k4pListGetTopBlock01';
  bd.blocks[lid] = {
    type: 'lists_get', id: lid, is_shadow: false, collapsed: false, disabled: false, deletable: true, movable: true,
    editable: true, visible: 'visible', location: [350, 80], shadows: {}, fields: { VAR: listIds[0].id },
    field_constraints: {}, field_extra_attr: {}, comment: null, mutation: '', is_output: true, parent_id: null,
  };
  bd.connections[lid] = {};
  const gid = 'k4pVarGetTopBlock0001';
  bd.blocks[gid] = {
    type: 'variables_get', id: gid, is_shadow: false, collapsed: false, disabled: false, deletable: true, movable: true,
    editable: true, visible: 'visible', location: [350, 160], shadows: {}, fields: { VAR: anyIds[0].id },
    field_constraints: {}, field_extra_attr: {}, comment: null, mutation: '', is_output: true, parent_id: null,
  };
  bd.connections[gid] = {};
  j.project_name = 'vseltest';
  fs.writeFileSync(out, JSON.stringify(j));
  return out;
}

// 行为探针脚本（生成到 _tmp/ 下，返回 JSON {ok, fails:[...]}）
const PROBE_LIST = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fails = [];
  const ok = (cond, msg) => { if (!cond) fails.push(msg); };
  const ws = Blockly.mainWorkspace;
  const all = ws.get_all_blocks();
  const f = all.find((x) => x.type === 'lists_get' && !x.parent_id).inputList.flatMap((i) => i.fieldRow).find((x) => x.name === 'VAR');
  const rect = (el) => el.getBoundingClientRect();
  const vis = (normal) => Array.from(normal.children)
    .filter((e) => /text_menu_item|img_menu_item|sub_menu_item/.test(e.className || '') && e.style.display !== 'none')
    .map((e) => e.textContent.replace(/\\s+/g, ' ').trim());
  const typeIn = async (input, v) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, v);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await sleep(60);
  };
  f.show_editor();
  await sleep(450);
  const menu = document.querySelector('#kitten_widget [class*="menu_wrap"]');
  const normal = menu && menu.querySelector('[class*="normal_menu_wrap"]');
  const bar = document.getElementById('k4p-vsel-bar');
  const input = bar && bar.querySelector('input');
  ok(!!menu && !!normal && !!bar && !!input, '面板/搜索栏未出现');
  if (input) {
    ok(menu.firstElementChild === bar, '向下展开时搜索栏应在最上');
    ok(!menu.style.bottom && !!menu.style.top, '应向下展开（style.top 有值）');
    ok(rect(bar).top - rect(menu).top <= 6, '搜索栏应贴近积木一侧（顶部）');
    ok(document.activeElement === input, '打开后面板默认应聚焦搜索框');
    ok(input.placeholder === '搜索列表…', '占位文字应为 搜索列表…');
    const initial = vis(normal);
    ok(initial.length === 23, '默认应显示 23 个列表项，实际 ' + initial.length);
    ok(initial[0] === 'adf' && initial[1] === '云列表' && initial[2] === '好友列表', '默认排序被改动：' + initial.slice(0, 4).join(','));
    input.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    input.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
    input.click();
    await sleep(80);
    ok(!!document.getElementById('k4p-vsel-bar') && document.activeElement === input, '点搜索框不应关闭面板或丢失焦点');
    await typeIn(input, '列');
    const v1 = vis(normal);
    ok(v1.length === 18 && v1[0] === '云列表', '过滤「列」结果或顺序不对：' + v1.slice(0, 3).join(','));
    const add = normal.querySelector('[class*="add_menu_item"]');
    ok(!!add && add.style.display === 'none', '搜索时「新建列表」应暂隐');
    const div = normal.querySelector('[class*="divider"]');
    ok(!!div && div.style.display === 'none', '搜索时列表分隔线应暂隐');
    await typeIn(input, 'APPLE');
    ok(JSON.stringify(vis(normal)) === JSON.stringify(['apple_list']), '不区分大小写搜索 APPLE 应只命中 apple_list');
    await typeIn(input, 'zzzz');
    const hint = normal.querySelector('.k4p-vsel-empty');
    ok(vis(normal).length === 0 && !!hint && hint.style.display === 'block', '无匹配时应显示空提示');
    ok(!!hint && hint.textContent === '没有匹配的列表', '空提示文字应为 没有匹配的列表');
    await typeIn(input, '');
    ok(JSON.stringify(vis(normal)) === JSON.stringify(initial), '清空关键字应恢复全部原顺序选项');
    ok(!!hint && hint.style.display === 'none', '清空后空提示应隐藏');
    await typeIn(input, '列');
    const item = Array.from(normal.children).find((e) => /text_menu_item/.test(e.className || '') && e.style.display !== 'none');
    ok(!!item && item.textContent.trim() === '云列表', '第一条匹配应为 云列表');
    if (item) {
      const r = rect(item);
      item.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: r.x + 8, clientY: r.y + 8 }));
      await sleep(50);
      ok(!!document.getElementById('k4p-vsel-bar'), '点选项 mousedown 时不应提前关面板');
      item.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: r.x + 8, clientY: r.y + 8 }));
      item.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: r.x + 8, clientY: r.y + 8 }));
      await sleep(300);
    }
    ok(f.get_text() === '云列表', '点选后应为 云列表，实际 ' + f.get_text());
    ok(!document.getElementById('k4p-vsel-bar') && !document.querySelector('#kitten_widget [class*="menu_wrap"]'), '点选后面板应关闭');
    const s = window.__k4pVsel.snapshot();
    ok(s.err === '' && s.opens >= 1, 'snapshot 异常：' + JSON.stringify(s));
  }
  return JSON.stringify({ ok: fails.length === 0, fails });
})()`;

const PROBE_VAR = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fails = [];
  const ok = (cond, msg) => { if (!cond) fails.push(msg); };
  const ws = Blockly.mainWorkspace;
  const all = ws.get_all_blocks();
  const f = all.find((x) => x.type === 'change_variable').inputList.flatMap((i) => i.fieldRow).find((x) => x.name === 'valname');
  const rect = (el) => el.getBoundingClientRect();
  const vis = (normal) => Array.from(normal.children)
    .filter((e) => /text_menu_item|img_menu_item|sub_menu_item/.test(e.className || '') && e.style.display !== 'none')
    .map((e) => e.textContent.replace(/\\s+/g, ' ').trim());
  const typeIn = async (input, v) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, v);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await sleep(60);
  };
  f.show_editor();
  await sleep(450);
  const menu = document.querySelector('#kitten_widget [class*="menu_wrap"]');
  const normal = menu && menu.querySelector('[class*="normal_menu_wrap"]');
  const bar = document.getElementById('k4p-vsel-bar');
  const input = bar && bar.querySelector('input');
  ok(!!menu && !!normal && !!bar && !!input, '面板/搜索栏未出现');
  if (input) {
    ok(menu.lastElementChild === bar, '向上展开时搜索栏应在最下');
    ok(!!menu.style.bottom && !menu.style.top, '应向上展开（style.bottom 有值）');
    ok(rect(menu).bottom - rect(bar).bottom <= 6, '搜索栏应贴近积木一侧（底部）');
    ok(document.activeElement === input, '打开后面板默认应聚焦搜索框');
    ok(input.placeholder === '搜索变量…', '占位文字应为 搜索变量…');
    const initial = vis(normal);
    ok(initial.length >= 40, '变量项数量异常：' + initial.length);
    ok(initial[0] === 'abcd' && initial[1] === '关卡' && initial[2] === '时间', '默认排序被改动：' + initial.slice(0, 4).join(','));
    await typeIn(input, 'APPLE');
    ok(JSON.stringify(vis(normal)) === JSON.stringify(['Apple2', 'apple']), 'APPLE 过滤应保留原顺序 Apple2,apple，实际 ' + vis(normal).join(','));
    await typeIn(input, '苹果');
    ok(JSON.stringify(vis(normal)) === JSON.stringify(['苹果汁', '苹果']), '「苹果」过滤应保留原顺序 苹果汁,苹果');
    await typeIn(input, '苹果');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
    await sleep(300);
    ok(f.get_text() === '苹果汁', 'Enter 应选中第一匹配 苹果汁，实际 ' + f.get_text());
    ok(!document.getElementById('k4p-vsel-bar') && !document.querySelector('#kitten_widget [class*="menu_wrap"]'), 'Enter 选中后面板应关闭');
    const s = window.__k4pVsel.snapshot();
    ok(s.err === '' && s.picks >= 1, 'snapshot 异常：' + JSON.stringify(s));
  }
  return JSON.stringify({ ok: fails.length === 0, fails });
})()`;

const PROBE_MISC = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fails = [];
  const ok = (cond, msg) => { if (!cond) fails.push(msg); };
  const ws = Blockly.mainWorkspace;
  const all = ws.get_all_blocks();
  const f = all.find((x) => x.type === 'lists_get' && !x.parent_id).inputList.flatMap((i) => i.fieldRow).find((x) => x.name === 'VAR');
  const countBlocks = () => ws.get_all_blocks().length;
  const visCount = () => Array.from(document.querySelectorAll('#kitten_widget [class*="normal_menu_wrap"] > [class*="text_menu_item"]'))
    .filter((e) => e.style.display !== 'none').length;
  f.show_editor();
  await sleep(450);
  const input = document.querySelector('#k4p-vsel-bar input');
  ok(!!input && document.activeElement === input, '打开后应聚焦搜索框');
  if (input) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    const key = (k, c) => input.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k, keyCode: c, which: c, bubbles: true, cancelable: true }));
    const n0 = countBlocks();
    input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    setter.call(input, 'lie');
    input.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }));
    await sleep(50);
    ok(visCount() === 23, '输入法组合过程中不应过滤');
    input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '列' }));
    setter.call(input, '列');
    input.dispatchEvent(new InputEvent('input', { bubbles: true }));
    await sleep(60);
    ok(visCount() === 18, '组合结束后应过滤到 18 项，实际 ' + visCount());
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', code: 'Backspace', keyCode: 8, bubbles: true, cancelable: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', code: 'Delete', keyCode: 46, bubbles: true, cancelable: true }));
    await sleep(80);
    ok(countBlocks() === n0, '搜索框里按 Backspace/Delete 不应删工作区积木');
    key('Escape', 27);
    await sleep(100);
    ok(input.value === '' && visCount() === 23 && !!document.getElementById('k4p-vsel-bar'), 'Esc 第一次应只清空关键字并恢复全部选项');
    key('Escape', 27);
    await sleep(300);
    ok(!document.getElementById('k4p-vsel-bar') && !document.querySelector('#kitten_widget [class*="menu_wrap"]'), 'Esc 第二次应关闭面板');
    const s = window.__k4pVsel.snapshot();
    ok(s.err === '' && s.filtered >= 1, 'snapshot 异常：' + JSON.stringify(s));
  }
  return JSON.stringify({ ok: fails.length === 0, fails });
})()`;

const PROBE_PLAIN = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fails = [];
  const ok = (cond, msg) => { if (!cond) fails.push(msg); };
  const ws = Blockly.mainWorkspace;
  const all = ws.get_all_blocks();
  const f = all.find((x) => x.type === 'change_variable').inputList.flatMap((i) => i.fieldRow).find((x) => x.name === 'method');
  const opens0 = window.__k4pVsel.snapshot().opens;
  f.show_editor();
  await sleep(450);
  ok(!!document.querySelector('#kitten_widget [class*="menu_wrap"]'), '普通下拉应正常弹出');
  ok(!document.getElementById('k4p-vsel-bar') && !document.querySelector('#kitten_widget .k4p-vsel-input'), '普通下拉不应加搜索栏');
  ok(window.__k4pVsel.snapshot().opens === opens0, '普通下拉不应计为变量/列表搜索');
  const item = document.querySelector('#kitten_widget [class*="text_menu_item"]');
  if (item) { item.click(); await sleep(250); }
  ok(f.get_text() === '增加' || f.get_text() === 'increase', '普通下拉选项仍应可点选');
  ok(!document.querySelector('#kitten_widget [class*="menu_wrap"]'), '普通下拉点选后应关闭');
  return JSON.stringify({ ok: fails.length === 0, fails });
})()`;

// 方向键只在搜索结果中移动高亮，Enter 选高亮项；未搜索时上下键不接管
const PROBE_KBD = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fails = [];
  const ok = (cond, msg) => { if (!cond) fails.push(msg); };
  const ws = Blockly.mainWorkspace;
  const f = ws.get_all_blocks().find((x) => x.type === 'lists_get' && !x.parent_id)
    .inputList.flatMap((i) => i.fieldRow).find((x) => x.name === 'VAR');
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  const key = (input, k, c) => input.dispatchEvent(new KeyboardEvent('keydown', {
    key: k, code: k, keyCode: c, which: c, bubbles: true, cancelable: true,
  }));
  const hl = (normal) => {
    const el = Array.from(normal.children).find((e) => e.style.background && e.style.background !== 'none');
    return el ? el.textContent.replace(/\\s+/g, ' ').trim() : '';
  };
  f.show_editor();
  await sleep(450);
  const normal = document.querySelector('#kitten_widget [class*="normal_menu_wrap"]');
  const input = document.querySelector('#k4p-vsel-bar input');
  ok(!!normal && !!input, '面板/搜索栏未出现');
  if (input && normal) {
    key(input, 'ArrowDown', 40);
    await sleep(40);
    ok(hl(normal) === '', '没打字时按 ↓ 不应高亮选项');
    ok(window.__k4pVsel.snapshot().nav === 0, '没打字时不应计入方向键导航');
    setter.call(input, '列');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await sleep(60);
    key(input, 'ArrowDown', 40);
    await sleep(30);
    ok(hl(normal) === '云列表', '↓ 第一次应高亮 云列表，实际 ' + hl(normal));
    key(input, 'ArrowDown', 40);
    await sleep(30);
    ok(hl(normal) === '好友列表', '↓ 第二次应高亮 好友列表，实际 ' + hl(normal));
    key(input, 'ArrowUp', 38);
    await sleep(30);
    ok(hl(normal) === '云列表', '↑ 应回到 云列表，实际 ' + hl(normal));
    key(input, 'ArrowUp', 38);
    await sleep(30);
    ok(hl(normal) === '苹果列表', '↑ 在首项应循环到最后一项 苹果列表，实际 ' + hl(normal));
    key(input, 'Enter', 13);
    await sleep(300);
    ok(f.get_text() === '苹果列表', 'Enter 应选中高亮项 苹果列表，实际 ' + f.get_text());
    ok(window.__k4pVsel.snapshot().nav === 4, '方向键计数应为 4');
  }
  return JSON.stringify({ ok: fails.length === 0, fails });
})()`;

// 退格/删除：没打过字 → 走编辑器默认快捷删除；打过字后再删光 → 一直屏蔽
const PROBE_DEL = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fails = [];
  const ok = (cond, msg) => { if (!cond) fails.push(msg); };
  const ws = Blockly.mainWorkspace;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  const key = (input, k, c) => input.dispatchEvent(new KeyboardEvent('keydown', {
    key: k, code: k, keyCode: c, which: c, bubbles: true, cancelable: true,
  }));
  const f = ws.get_all_blocks().find((x) => x.type === 'lists_get' && !x.parent_id)
    .inputList.flatMap((i) => i.fieldRow).find((x) => x.name === 'VAR');
  const n0 = ws.get_all_blocks().length;
  ws.get_top_blocks().find((b) => b.type === 'variables_get').select();
  f.show_editor();
  await sleep(450);
  const input = document.querySelector('#k4p-vsel-bar input');
  ok(!!input, '面板/搜索栏未出现');
  if (input) {
    key(input, 'Backspace', 8);
    await sleep(250);
    ok(ws.get_all_blocks().length === n0 - 1, '没打字时按 Backspace 应删掉选中积木');
    ok(!document.getElementById('k4p-vsel-bar'), '没打字按 Backspace 后面板应关闭');
    ok(window.__k4pVsel.snapshot().del >= 1, '默认删除转发计数应 >= 1');
    f.show_editor();
    await sleep(450);
    const input2 = document.querySelector('#k4p-vsel-bar input');
    ok(!!input2, '第二次打开面板失败');
    if (input2) {
      setter.call(input2, '列');
      input2.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(50);
      setter.call(input2, '');
      input2.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(50);
      key(input2, 'Backspace', 8);
      key(input2, 'Delete', 46);
      await sleep(200);
      ok(ws.get_all_blocks().length === n0 - 1, '打过字后再删光，Backspace/Delete 仍不应删积木');
      ok(!!document.getElementById('k4p-vsel-bar'), '打过字后按退格不应关闭搜索面板');
    }
  }
  return JSON.stringify({ ok: fails.length === 0, fails });
})()`;

// 滚动条右侧/底部热区：贴屏幕边缘和向左/上扩展区都能直接拖动
const PROBE_SBAR = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fails = [];
  const ok = (cond, msg) => { if (!cond) fails.push(msg); };
  const ws = Blockly.mainWorkspace;
  const p = ws.get_scrollbar();
  const v = p && p.v_scroll, h = p && p.h_scroll;
  const vr = v && v.outer_svg_.getBoundingClientRect();
  const hr = h && h.outer_svg_.getBoundingClientRect();
  ok(!!vr && !!hr && !!window.__k4pSbar, '滚动条或 k4p-sbar 未就绪');
  const drag = async (x, y, dx, dy, label) => {
    const el = document.elementFromPoint(x, y);
    if (!el) { fails.push(label + '：坐标 ' + Math.round(x) + ',' + Math.round(y) + ' 上无元素'); return; }
    el.dispatchEvent(new MouseEvent('mousedown', { clientX: x, clientY: y, button: 0, bubbles: true, cancelable: true }));
    await sleep(40);
    document.body.dispatchEvent(new MouseEvent('mousemove', { clientX: x + dx, clientY: y + dy, bubbles: true, cancelable: true }));
    await sleep(40);
    document.body.dispatchEvent(new MouseEvent('mouseup', { clientX: x + dx, clientY: y + dy, button: 0, bubbles: true, cancelable: true }));
    await sleep(60);
  };
  if (vr && hr && window.__k4pSbar) {
    ok(vr.width > 0 && hr.width > 0, '两方向滚动条应可见：' + JSON.stringify([vr, hr]));
    const v0 = ws.content_offset_by_view[1];
    await drag(window.innerWidth - 2, vr.top + vr.height * 0.5, 0, -120, '右边缘');
    ok(ws.content_offset_by_view[1] !== v0, '屏幕右边缘应能拖动垂直滚动条');
    const h0 = ws.content_offset_by_view[0];
    await drag(hr.left + hr.width * 0.5, window.innerHeight - 2, -120, 0, '下边缘');
    ok(ws.content_offset_by_view[0] !== h0, '屏幕下边缘应能拖动水平滚动条');
    const v1 = ws.content_offset_by_view[1];
    await drag(Math.min(vr.left - 20, window.innerWidth - 35), vr.top + vr.height * 0.5, 0, 90, '左扩展');
    ok(ws.content_offset_by_view[1] !== v1, '垂直条向左扩展区应能拖动');
    const hr2 = h.outer_svg_.getBoundingClientRect();
    const h1 = ws.content_offset_by_view[0];
    await drag(hr2.left + hr2.width * 0.5, hr2.top - 10, -100, 0, '上扩展');
    ok(ws.content_offset_by_view[0] !== h1, '水平条向上扩展区应能拖动');
    const s = window.__k4pSbar.snapshot();
    ok(s.err === '' && s.hits >= 4, 'snapshot 异常：' + JSON.stringify(s));
  }
  return JSON.stringify({ ok: fails.length === 0, fails });
})()`;

function parse_probe_value(stdout) {
  const lines = stdout.split(/\r?\n/);
  const ln = lines.find((l) => /inject → /.test(l));
  if (!ln) {
    const exc = lines.find((l) => /inject EXC|EXCEPTION/.test(l));
    return { parseErr: exc ? exc.slice(0, 300) : '没有 inject 输出' };
  }
  const jsonPart = ln.slice(ln.indexOf('inject → ') + 'inject → '.length).trim();
  try {
    const outer = JSON.parse(jsonPart);
    // ed.js 打印的 r.result 形如 {"result":{"type":"string","value":"{...}"}}
    const r = outer && outer.result ? outer.result : outer;
    const val = r && typeof r === 'object' && 'value' in r ? r.value : undefined;
    if (typeof val !== 'string') return { parseErr: '返回值不是字符串：' + String(val).slice(0, 120) };
    return JSON.parse(val);
  } catch (e) {
    return { parseErr: '解析探针返回值失败：' + String(e.message || e).slice(0, 160) };
  }
}

function run_case(name, work, scriptSrc, exe) {
  const sp = path.join(ROOT, '_tmp', '_t_' + name + '.js');
  fs.writeFileSync(sp, scriptSrc);
  const ed = path.join(ROOT, '_probe', 'ed.js');
  const r = spawnSync(process.execPath, [
    ed, '--nogpu', '--exe=' + exe, '--file=' + work, '--ready', '--settle=400', '--inject=' + sp,
  ], { cwd: ROOT, encoding: 'utf8', timeout: 90000 });
  if (r.error) { record('behave.' + name, false, String(r.error.message || r.error)); return; }
  const parsed = parse_probe_value((r.stdout || '') + (r.stderr || ''));
  if (parsed.parseErr) { record('behave.' + name, false, parsed.parseErr); return; }
  record('behave.' + name, !!parsed.ok, parsed.ok ? '' : (parsed.fails || []).join('；'));
}

function check_behavior() {
  console.log('\n[4/4] 行为回归（探针副本）');
  if (!fs.existsSync(path.join(ROOT, '_probe', 'ed.js'))) {
    record('behave.setup', false, '缺少 _probe/ed.js（本地探针不入库）');
    return;
  }
  let exe;
  try {
    exe = ensure_probe_copy();
    record('behave.test-copy', true, exe);
  } catch (e) {
    record('behave.test-copy', false, String(e.message || e));
    return;
  }
  let vselWork = '';
  if (!opt.only || opt.only.some((n) => n.indexOf('vsel') === 0)) {
    try {
      vselWork = ensure_vsel_work();
      record('behave.vsel-work', true, path.basename(vselWork));
    } catch (e) {
      record('behave.vsel-work', false, String(e.message || e));
    }
  }
  const cases = [
    { name: 'vsel_list', work: vselWork, src: PROBE_LIST },
    { name: 'vsel_var', work: vselWork, src: PROBE_VAR },
    { name: 'vsel_misc', work: vselWork, src: PROBE_MISC },
    { name: 'vsel_plain', work: path.join(ROOT, '_probe', 'var3.bcm4'), src: PROBE_PLAIN },
    { name: 'vsel_kbd', work: vselWork, src: PROBE_KBD },
    { name: 'vsel_del', work: vselWork, src: PROBE_DEL },
    { name: 'sbar_hot', work: path.join(ROOT, '_probe', 'chipmunk2d.bcm4'), src: PROBE_SBAR },
  ];
  for (const c of cases) {
    if (opt.only && !opt.only.includes(c.name)) continue;
    if (!c.work || !fs.existsSync(c.work)) { record('behave.' + c.name, false, '缺测试作品：' + (c.work || '?')); continue; }
    run_case(c.name, c.work, c.src, exe);
  }
}

function main() {
  console.log('工作流测试：' + opt.target);
  const staticOk = check_static();
  if (!opt.staticOnly && staticOk) check_behavior();
  const failed = results.filter((r) => !r.ok);
  console.log('\n================ 结果：' + (results.length - failed.length) + '/' + results.length + ' 通过 ================');
  if (failed.length) {
    for (const f of failed) console.log('  FAIL ' + f.name + (f.detail ? ' — ' + f.detail : ''));
    process.exit(1);
  }
}

try { main(); } catch (e) { console.error(e && e.stack || e); process.exit(1); }
