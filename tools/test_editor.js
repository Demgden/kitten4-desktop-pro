'use strict';
/**
 * 工作流测试工具：一条命令跑完「静态检查 + 官方备份重打比对 + 行为回归」。
 *
 * 用法：
 *   node tools/test_editor.js                 # 全部（静态 + 重打比对 + 行为回归）
 *   node tools/test_editor.js --static        # 只做静态检查 + 官方备份重打比对（不启动编辑器，几秒）
 *   node tools/test_editor.js --only=vsel_list,ux_wheel  # 只跑指定行为用例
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

// cull 拖动回归作品：var3 整体平移到远离画布原点的位置（原点落在视口外），
// 再追加一个独立的 wait 顶层栈（吸附预览用后一个插入标记，旧版 cull 会把它按原点坐标藏掉）
function ensure_cull_work() {
  const src = path.join(ROOT, '_probe', 'var3.bcm4');
  if (!fs.existsSync(src)) throw new Error('缺少本地测试作品 _probe/var3.bcm4');
  const out = path.join(ROOT, '_tmp', '_t_culldrag.bcm4');
  const j = JSON.parse(fs.readFileSync(src, 'utf8'));
  const D = 3000;
  const a = Object.values(j.theatre.actors)[0];
  const bd = a.block_data_json;
  for (const id of Object.keys(bd.blocks)) {
    const b = bd.blocks[id];
    if (!b.parent_id && b.location) b.location = [b.location[0] + D, b.location[1] + D];
  }
  a.workspace_offset = { x: 184 - D * 0.9, y: 108 - D * 0.9 };
  const tw = JSON.parse(JSON.stringify(bd.blocks['1A7LUWie502hO2zsV0BG']));
  const ts = JSON.parse(JSON.stringify(bd.blocks['lorR4bUDaQIpVoGk6O8c']));
  const WID = 'k4pCullDragTarget001x', SID = 'k4pCullDragShadow001x';
  tw.id = WID;
  tw.parent_id = null;
  tw.location = [D + 500, D + 500];
  tw.shadows.time = tw.shadows.time.replace(/id='[^']+'/, "id='" + SID + "'");
  ts.id = SID;
  ts.parent_id = WID;
  ts.location = [0, 0];
  bd.blocks[WID] = tw;
  bd.blocks[SID] = ts;
  bd.connections[WID] = {};
  bd.connections[WID][SID] = bd.connections['1A7LUWie502hO2zsV0BG']['lorR4bUDaQIpVoGk6O8c'];
  bd.connections[SID] = {};
  j.project_name = 'culldrag';
  fs.writeFileSync(out, JSON.stringify(j));
  return out;
}


// ux 搜索跳转回归作品：从 petal_only 里只留「计算器」(7261 块) 和「血条」(118 块) 两个角色，
// 初始是重角色计算器；探针先切到血条，再搜「玩家移动」点结果跳回计算器（触发加载遮罩）
function ensure_ux_jump_work() {
  const src = path.join(ROOT, '_probe', 'petal_only.bcm4');
  if (!fs.existsSync(src)) throw new Error('缺少本地测试作品 _probe/petal_only.bcm4');
  const out = path.join(ROOT, '_tmp', '_t_uxjump.bcm4');
  const j = JSON.parse(fs.readFileSync(src, 'utf8'));
  const keepNames = ['计算器', '血条'];
  const keep = [];
  for (const id of Object.keys(j.theatre.actors)) {
    if (keepNames.includes(j.theatre.actors[id].name)) keep.push(id);
    else delete j.theatre.actors[id];
  }
  for (const gid of Object.keys(j.theatre.groups || {})) {
    const g = j.theatre.groups[gid];
    g.actors = (g.actors || []).filter((a) => keep.includes(a));
    if (!g.actors.length) delete j.theatre.groups[gid];
  }
  for (const sid of Object.keys(j.theatre.scenes || {})) {
    const sc = j.theatre.scenes[sid];
    if (Array.isArray(sc.actors)) sc.actors = sc.actors.filter((a) => keep.includes(a));
  }
  j.project_name = 'uxjump';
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

// 整页缩放后滚动条位置校准：布局尺寸变了而官方 svg_resize 尚未跑完时，
// 滚动条必须仍贴齐画布右/下边缘（不偏内、不偏外）
const PROBE_SBAR_ZOOM = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fails = [];
  const ok = (cond, msg) => { if (!cond) fails.push(msg); };
  const ws = Blockly.mainWorkspace;
  const inj = ws.get_injection_div();
  const p = ws.get_scrollbar();
  const v = p && p.v_scroll, h = p && p.h_scroll;
  ok(!!inj && !!v && !!h && !!window.__k4pSbar, '滚动条 / k4p-sbar 未就绪');
  if (!inj || !v || !h) return JSON.stringify({ ok: false, fails });
  const check = (label) => {
    const ir = inj.getBoundingClientRect();
    const vr = v.outer_svg_.getBoundingClientRect();
    const hr = h.outer_svg_.getBoundingClientRect();
    ok(Math.abs(vr.right - ir.right) <= 2.5,
      label + '：垂直条右缘应贴画布右缘，偏差 ' + (vr.right - ir.right).toFixed(1) + 'px');
    ok(Math.abs(hr.bottom - ir.bottom) <= 2.5,
      label + '：水平条下缘应贴画布下缘，偏差 ' + (hr.bottom - ir.bottom).toFixed(1) + 'px');
  };
  check('初始');
  const oldW = inj.style.width, oldH = inj.style.height;
  inj.style.width = Math.max(400, inj.offsetWidth - 140) + 'px';
  inj.style.height = Math.max(300, inj.offsetHeight - 120) + 'px';
  await sleep(450);
  check('缩小后');
  inj.style.width = oldW;
  inj.style.height = oldH;
  await sleep(450);
  check('还原后');
  const s = window.__k4pSbar.snapshot();
  ok(s.err === '' && s.fixes >= 2, '校准计数/异常：' + JSON.stringify(s));
  return JSON.stringify({ ok: fails.length === 0, fails });
})()`;

// if 子树 diff 判等回归：lists_get_value 从 last 切回 first（补回 INDEX 影子）再拖变量进 INDEX，
// doc 里父块必须换新（带 shadows.INDEX），连接类型必须是 value，不能留下「影子+真积木」两条 INDEX
const PROBE_MUT_LGV = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fails = [];
  const ok = (cond, msg) => { if (!cond) fails.push(msg); };
  const ws = Blockly.mainWorkspace;
  const lgvId = 'k4pMutLgvTest0001';
  const vgId = 'k4pMutVarGetTest01';
  const capId = 'k4pMutCapTest0001';
  window.__k4pDocOn = 1;
  let vid = null;
  try {
    const j0 = Blockly.json.workspace_to_json(ws);
    for (const id in j0.blocks) {
      const b = j0.blocks[id];
      if (b && b.type === 'variables_get' && b.fields && b.fields.VAR) { vid = b.fields.VAR; break; }
    }
  } catch (e) {}
  ok(!!vid, '测试作品里找不到 variables_get 的变量 id');
  const b = ws.new_block('lists_get_value', lgvId);
  ok(!!b, 'new_block lists_get_value 失败');
  if (b) {
    b.set_field_value('last', 'TYPE');
    await sleep(120);
    b.set_field_value('first', 'TYPE');
    await sleep(120);
    const vg = ws.new_block('variables_get', vgId);
    ok(!!vg, 'new_block variables_get 失败');
    if (vg) {
      vg.set_field_value(vid, 'VAR');
      const inp = b.get_input('INDEX');
      ok(!!inp && !!inp.connection, '切回 first 后没有 INDEX 输入');
      if (inp && inp.connection) {
        inp.connection.connect(vg.output_connection);
        await sleep(200);
        const cap = ws.new_block('lists_get_value', capId);
        window.__k4pDoc = null;
        if (cap) cap.set_field_value('last', 'TYPE');
        await sleep(180);
        const d = window.__k4pDoc;
        ok(!!d, '没抓到 doc 快照（mutation 事件未触发？）');
        if (d) {
          const blk = d.blocks && d.blocks[lgvId];
          const conns = (d.connections && d.connections[lgvId]) || {};
          const cvg = conns[vgId];
          ok(!!blk, 'doc 里缺父块');
          ok(!!blk && blk.shadows && typeof blk.shadows.INDEX === 'string' && blk.shadows.INDEX.length > 0,
            'doc 父块缺 shadows.INDEX（块没被替换）');
          const keys = Object.keys(conns);
          ok(keys.length === 1 && keys[0] === vgId, 'doc 里 INDEX 连接应只有变量块，实际 ' + JSON.stringify(keys));
          ok(!!cvg && cvg.input_name === 'INDEX' && cvg.input_type === 'value',
            'doc 里变量块连接类型应为 value，实际 ' + JSON.stringify(cvg));
          ok(!!d.blocks[vgId] && d.blocks[vgId].parent_id === lgvId, 'doc 里变量块 parent_id 不对');
        }
        const j = Blockly.json.workspace_to_json(ws);
        const wc = (j.connections && j.connections[lgvId]) || {};
        ok(Object.keys(wc).length === 1 && !!wc[vgId] && wc[vgId].input_type === 'value',
          '工作区 INDEX 连接不对 ' + JSON.stringify(Object.keys(wc)));
      }
    }
  }
  return JSON.stringify({ ok: fails.length === 0, fails });
})()`;


// 变量/列表积木栏：首次打开时顶部面板的 foreignObject 不能挡住第一个积木；且积木仍能拖出来
const PROBE_UX_FLYOUT = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fails = [];
  const ok = (cond, msg) => { if (!cond) fails.push(msg); };
  const ws = Blockly.mainWorkspace;
  // 探针默认最小化窗口，CSS transition 可能不推进；关掉飞窗滑入动画，位置直接到位
  try { const fo = ws.get_toolbox().flyout.get_svg_root && ws.get_toolbox().flyout.get_svg_root(); if (fo) fo.setAttribute('disable-animation', 'true'); } catch (e) {}
  const clickCat = async (name) => {
    const row = Array.from(document.querySelectorAll('.blocklyToolboxDiv .blocklyTreeLabel')).find((e) => (e.textContent || '').trim() === name);
    if (!row) return false;
    const rr = row.getBoundingClientRect();
    for (const type of ['mousedown', 'mouseup', 'click']) {
      row.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window, clientX: rr.left + 10, clientY: rr.top + 10, button: 0 }));
    }
    await sleep(700);
    return true;
  };
  const testCat = async (catName, widgetId) => {
    ok(await clickCat(catName), catName + ' 分类未找到');
    const fl = ws.get_toolbox().flyout;
    ok(fl.is_visible(), catName + ' 飞窗未打开');
    const tops = fl.get_workspace().get_top_blocks(false);
    ok(tops.length > 0, catName + ' 飞窗里没有积木');
    if (!tops.length) return;
    const b = tops[0];
    const br = b.svg_group.getBoundingClientRect();
    const cx = br.left + br.width / 2, cy = br.top + br.height / 2;
    const hit = document.elementFromPoint(cx, cy);
    ok(!!hit && b.svg_group.contains(hit), catName + ' 首个积木中心被挡住: ' + (hit ? hit.tagName + '.' + String(hit.getAttribute('class') || '') : 'null'));
    const fo = fl.get_workspace().get_canvas().querySelector('foreignObject');
    ok(!!fo && getComputedStyle(fo).pointerEvents === 'none', catName + ' foreignObject 未设为 pointer-events:none');
    ok(!!fo && fo.firstElementChild && getComputedStyle(fo.firstElementChild).pointerEvents === 'auto', catName + ' 面板内容应保持可点');
    const widget = document.getElementById(widgetId);
    if (widget) {
      const wb = widget.querySelector('[class*="add_variable_btn"]') || widget;
      const wr = wb.getBoundingClientRect();
      const wh = document.elementFromPoint(wr.left + wr.width / 2, wr.top + wr.height / 2);
      ok(!!wh && widget.contains(wh), catName + ' 顶部面板按钮被挡或不可点');
    }
    const n0 = ws.get_all_blocks().length;
    const x = cx, y = cy;
    const fire = (el, type, px, py, buttons) => el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window, clientX: px, clientY: py, button: 0, buttons: buttons || 1 }));
    fire(hit || b.svg_group, 'mousedown', x, y, 1);
    await sleep(40);
    for (let i = 1; i <= 8; i++) { fire(document.body, 'mousemove', x + i * 30, y + i * 10, 1); await sleep(20); }
    fire(document.body, 'mouseup', x + 240, y + 80, 0);
    await sleep(350);
    ok(ws.get_all_blocks().length === n0 + 1, catName + ' 首个积木首次打开时应能拖出新积木: ' + n0 + '→' + ws.get_all_blocks().length);
  };
  await testCat('列表', 'list_widget');
  await testCat('变量', 'variable_widget');
  return JSON.stringify({ ok: fails.length === 0, fails });
})()`;

// 函数头拖动后松手不进重命名；原地点击仍进重命名
const PROBE_UX_RENAME = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fails = [];
  const ok = (cond, msg) => { if (!cond) fails.push(msg); };
  const ws = Blockly.mainWorkspace;
  ws.start_drag_metrics = ws.get_metrics(); ws.scroll(-146, 108); ws.scroll(-146, 108);
  await sleep(250);
  const def = ws.get_all_blocks().find((b) => b.type === 'procedures_2_defnoreturn');
  ok(!!def, '测试作品里找不到函数定义积木');
  if (!def) return JSON.stringify({ ok: false, fails });
  const field = def.inputList.flatMap((i) => i.fieldRow).find((f) => f.name === 'NAME');
  const fg = field.field_group;
  const fire = (el, type, x, y, buttons) => el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, button: 0, buttons: buttons || 1 }));
  const dialogOpen = () => !!document.querySelector('[class*="CUI-dialog-open-dialog"]');
  let r = fg.getBoundingClientRect();
  let x = r.left + r.width / 2, y = r.top + r.height / 2;
  let hit = document.elementFromPoint(x, y);
  ok(!!hit && def.svg_group.contains(hit), '函数名区域没有命中积木');
  fire(hit || fg, 'mousedown', x, y, 1);
  await sleep(40);
  for (let i = 1; i <= 8; i++) { fire(document.body, 'mousemove', x + i * 10, y + i * 4, 1); await sleep(20); }
  const upHit = document.elementFromPoint(x + 80, y + 32);
  fire(upHit || fg, 'mouseup', x + 80, y + 32, 0);
  await sleep(300);
  ok(!dialogOpen(), '拖动函数头后松手不应弹出重命名框');
  ok(!document.querySelector('[class*="CUI-dialog-body"]') || !/函数\\s*名称/.test((document.querySelector('[class*="CUI-dialog-body"]') || {}).innerText || ''), '拖动后出现了函数重命名弹窗');
  // 原地点击（不移动）仍应进入重命名
  r = fg.getBoundingClientRect();
  x = r.left + r.width / 2; y = r.top + r.height / 2;
  hit = document.elementFromPoint(x, y);
  fire(hit || fg, 'mousedown', x, y, 1);
  await sleep(40);
  fire(hit || fg, 'mouseup', x, y, 0);
  await sleep(350);
  ok(dialogOpen(), '原地点击函数名仍应弹出重命名框');
  const s = window.__k4pUx && window.__k4pUx.snapshot();
  ok(!!s && s.err === '', 'ux snapshot 异常：' + JSON.stringify(s));
  return JSON.stringify({ ok: fails.length === 0, fails });
})()`;

// 滚轮：滑到边界后吞掉余速；下拉关闭后残余惯性不落到积木区；停手/反向恢复
const PROBE_UX_WHEEL = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fails = [];
  const ok = (cond, msg) => { if (!cond) fails.push(msg); };
  const ws = Blockly.mainWorkspace;
  const U = window.__k4pUx;
  ok(!!U && U.snapshot().on, 'ux 未装载');
  if (!U) return JSON.stringify({ ok: false, fails });
  const wev = (el, dx, dy) => {
    const r = el.getBoundingClientRect();
    const e = new WheelEvent('wheel', { bubbles: true, cancelable: true, view: window, deltaX: dx, deltaY: dy, clientX: r.left + 20, clientY: r.top + 20 });
    const ret = el.dispatchEvent(e);
    return { prevented: !ret || e.defaultPrevented };
  };
  const snap = () => U.snapshot().wheel;
  // 1) 下拉面板在顶部继续上滑：应被吞并标记边界
  const f = ws.get_all_blocks().find((b) => b.type === 'lists_get' && !b.parent_id)
    .inputList.flatMap((i) => i.fieldRow).find((x) => x.name === 'VAR');
  f.show_editor();
  await sleep(450);
  const norm = document.querySelector('#kitten_widget [class*="normal_menu_wrap"]');
  ok(!!norm, '列表面板未出现');
  const svg = ws.get_parent_svg();
  if (norm) {
    norm.scrollTop = 0;
    await sleep(180);
    const w0 = snap();
    const r1 = wev(norm, 0, -120);
    ok(r1.prevented && snap().edge > w0.edge, '下拉在顶部继续上滑应被拦截并计边界: ' + JSON.stringify(snap()));
    // 2) 停手 200ms 后新手势正常下滑（中途）应放行
    await sleep(210);
    const wm = snap();
    wev(norm, 0, 120);
    ok(snap().swallowed === wm.swallowed, '下拉中部正常下滑不应被吞: ' + JSON.stringify([wm, snap()]));
    // 3) 立刻关闭面板（80ms < 140ms，仍在同一惯性串内），残余惯性落到积木区应被吞 context 切换
    const input = document.querySelector('#k4p-vsel-bar input');
    if (input) input.blur();
    await sleep(80);
    const y0 = ws.content_offset_by_view[1];
    const w1 = snap();
    const r2 = wev(svg, 0, 120);
    ok(r2.prevented && snap().swallowed > w1.swallowed, '下拉关闭后残余惯性落到积木区应被拦截: ' + JSON.stringify(snap()));
    ok(snap().ctxSwitch > w1.ctxSwitch, '上下文切换计数未增加: ' + JSON.stringify(snap()));
    ok(ws.content_offset_by_view[1] === y0, '残余惯性不应滚动积木区');
    // 4) 停手 200ms 后是新手势，应放行
    await sleep(210);
    const w2 = snap();
    const r3 = wev(svg, 0, -120);
    ok(!r3.prevented && snap().swallowed === w2.swallowed, '停手后新手势应放行: ' + JSON.stringify(snap()));
  }
  // 5) 积木区滚到底后继续下滑：应被吞；反向推视为新手势
  await sleep(200);
  ws.on_wheel_scroll({ deltaY: 1e6, deltaX: 0, deltaMode: 0, ctrlKey: false, shiftKey: false, preventDefault() {} });
  await sleep(180);
  await sleep(160);
  const w3 = snap();
  const r4 = wev(svg, 0, 80);
  ok(r4.prevented && snap().edge > w3.edge, '积木区在底部继续下滑应被拦截: ' + JSON.stringify(snap()));
  const r4b = wev(svg, 0, 80);
  ok(r4b.prevented && snap().swallowed === w3.swallowed + 2, '积木区底部连续惯性应继续被吞');
  const r4c = wev(svg, 0, -80);
  ok(!r4c.prevented && snap().reversed > w3.reversed, '同区域反向推应视为新手势/反向恢复');
  // 6) 积木栏飞窗滚到底后继续下滑：应被吞
  await sleep(200);
  const row = Array.from(document.querySelectorAll('.blocklyToolboxDiv .blocklyTreeLabel')).find((e) => (e.textContent || '').trim() === '列表');
  const rr = row.getBoundingClientRect();
  for (const type of ['mousedown', 'mouseup', 'click']) row.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window, clientX: rr.left + 10, clientY: rr.top + 10, button: 0 }));
  await sleep(700);
  const fl = ws.get_toolbox().flyout;
  fl.scrollbar_.set(1e6);
  await sleep(200);
  const w4 = snap();
  const r5 = wev(fl.svg_group, 0, 80);
  ok(r5.prevented && snap().edge > w4.edge, '飞窗在底部继续下滑应被拦截: ' + JSON.stringify(snap()));
  await sleep(180);
  const w5 = snap();
  const off0 = fl.scrollbar_.workspace_.content_offset_by_view[1];
  wev(fl.svg_group, 0, -80);
  ok(snap().swallowed === w5.swallowed, '飞窗反向滚不应被脚本吞');
  await sleep(120);
  const off1 = fl.scrollbar_.workspace_.content_offset_by_view[1];
  ok(off1 < off0, '飞窗反向上滚应真的滚动: ' + off0 + '→' + off1);
  const s = U.snapshot();
  ok(s.err === '', 'ux snapshot 异常：' + JSON.stringify(s));
  return JSON.stringify({ ok: fails.length === 0, fails });
})()`;

// Ctrl+V 粘贴：默认落在鼠标位置（与右键粘贴同一套坐标换算），连续粘贴按原偏移 (48, 96) 向右下，
// 鼠标移动/撤销后按规则归位；不再检测落点是否和已有积木/连接重叠（悬停在原积木原位粘贴不被挤开）
const PROBE_UX_PASTE = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fails = [];
  const ok = (cond, msg) => { if (!cond) fails.push(msg); };
  const ws = Blockly.mainWorkspace;
  const U = window.__k4pUx;
  ok(!!U && U.snapshot().on, 'ux 未装载');
  if (!U) return JSON.stringify({ ok: false, fails });
  const svg = ws.get_parent_svg();
  const sr = svg.getBoundingClientRect();
  const fireM = (el, type, x, y, buttons) => el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, button: 0, buttons: buttons || 0 }));
  const key = (code, ch) => document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ctrlKey: true, keyCode: code, which: code, key: ch }));
  // 官方右键粘贴的鼠标坐标换算（用于校验落点）
  const pointOf = (cx, cy) => {
    const p = ws.utils.mouse_to_svg({ clientX: cx, clientY: cy }, svg, ws.get_inverse_screen_ctm());
    const ro = ws.get_origin_offset_in_pixels();
    const st = svg.style.transform || svg.getAttribute('transform') || '';
    const m = st.match(/translate\\(\\s*([+-]?\\d*\\.?\\d+)[^,]*,\\s*([+-]?\\d*\\.?\\d+)/);
    const tr = m ? { x: +m[1], y: +m[2] } : { x: 0, y: 0 };
    return { x: (p.x + tr.x - ro[0]) / ws.scale, y: (p.y + tr.y - ro[1]) / ws.scale };
  };
  const b = ws.get_top_blocks().filter((x) => !x.is_shadow())[0];
  ok(!!b, '作品里没有积木');
  if (!b) return JSON.stringify({ ok: false, fails });
  const r = b.svg_group.getBoundingClientRect();
  const hit0 = document.elementFromPoint(r.left + 20, r.top + 16);
  fireM(hit0 || b.svg_group, 'mousedown', r.left + 20, r.top + 16, 1);
  await sleep(40);
  fireM(hit0 || b.svg_group, 'mouseup', r.left + 20, r.top + 16, 0);
  await sleep(150);
  ok(ws.runtime_data.selected && ws.runtime_data.selected.id === b.id, '未选中要复制的积木');
  key(67, 'c');
  await sleep(140);
  ok(!!ws.runtime_data.clipboard.get_content(), 'Ctrl+C 没复制到剪贴板');
  const pasteAt = async (mx, my) => {
    fireM(document.body, 'mousemove', mx, my, 0);
    await sleep(35);
    const before = new Set(ws.get_all_blocks().map((x) => x.id));
    key(86, 'v');
    await sleep(240);
    const added = ws.get_all_blocks().filter((x) => !before.has(x.id) && !x.parent_id);
    if (!added[0]) return null;
    const rr = added[0].svg_group.getBoundingClientRect();
    return { id: added[0].id, xy: Array.from(added[0].get_relative_to_surface_xy()), rect: [rr.left, rr.top, rr.width, rr.height] };
  };
  const near = (p, exp, tol) => p && Math.abs(p.xy[0] - exp.x) <= tol && Math.abs(p.xy[1] - exp.y) <= tol;
  const cursorNearCorner = (p, mx, my) => p && (mx - p.rect[0]) >= -4 && (mx - p.rect[0]) <= 60 && (my - p.rect[1]) >= -4 && (my - p.rect[1]) <= 40;
  // 1) 鼠标在画布中间：第一块落在鼠标处
  const tx = Math.round(sr.left + sr.width * 0.5), ty = Math.round(sr.top + sr.height * 0.45);
  const exp1 = pointOf(tx, ty);
  const p1 = await pasteAt(tx, ty);
  ok(!!p1, 'Ctrl+V 没有生成积木');
  ok(near(p1, exp1, 2.5), '第一块没落在鼠标处: ' + JSON.stringify(p1 && p1.xy) + ' 期望 ' + JSON.stringify(exp1));
  ok(cursorNearCorner(p1, tx, ty), '鼠标不在粘贴出的积木左上角附近: ' + JSON.stringify(p1 && p1.rect));
  // 2) 鼠标不动连按：按原步长 (48, 96) 右下偏移
  const p2 = await pasteAt(tx, ty);
  const p3 = await pasteAt(tx, ty);
  ok(!!p2 && !!p3 && p2.id !== p1.id && p3.id !== p2.id, '连续粘贴没有生成新积木');
  if (p1 && p2 && p3) {
    const d12 = [p2.xy[0] - p1.xy[0], p2.xy[1] - p1.xy[1]];
    const d23 = [p3.xy[0] - p2.xy[0], p3.xy[1] - p2.xy[1]];
    ok(Math.abs(d12[0] - 48) <= 0.1 && Math.abs(d12[1] - 96) <= 0.1, '第二次粘贴偏移不是 (48,96): ' + JSON.stringify(d12));
    ok(Math.abs(d23[0] - 48) <= 0.1 && Math.abs(d23[1] - 96) <= 0.1, '第三次粘贴偏移不是 (48,96): ' + JSON.stringify(d23));
  }
  // 3) 撤销最后一块后再粘贴：补回原来的位置（链尾剪掉）
  document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ctrlKey: true, keyCode: 90, which: 90, key: 'z' }));
  await sleep(300);
  const p4 = await pasteAt(tx, ty);
  ok(!!p4 && !!p3 && Math.abs(p4.xy[0] - p3.xy[0]) <= 2 && Math.abs(p4.xy[1] - p3.xy[1]) <= 2, '撤销后再粘贴没补回第三格: ' + JSON.stringify([p3 && p3.xy, p4 && p4.xy]));
  // 4) 鼠标换到另一处：重新贴鼠标
  const nx = Math.round(sr.left + sr.width * 0.72), ny = Math.round(sr.top + sr.height * 0.68);
  const expN = pointOf(nx, ny);
  const p5 = await pasteAt(nx, ny);
  ok(near(p5, expN, 2.5), '换鼠标位置后没落在新鼠标处: ' + JSON.stringify(p5 && p5.xy) + ' 期望 ' + JSON.stringify(expN));
  ok(cursorNearCorner(p5, nx, ny), '鼠标不在新粘贴积木左上角附近');
  // 5) 鼠标停在原积木原位（与已有积木完全重叠）：仍贴在鼠标处，不被挤开（旧逻辑检测到位置相同会 +48,+96）
  const ctm = svg.getScreenCTM();
  const org = b.get_relative_to_surface_xy();
  const sp = svg.createSVGPoint();
  const st = svg.style.transform || svg.getAttribute('transform') || '';
  const tm = st.match(/translate\\(\\s*([+-]?\\d*\\.?\\d+)[^,]*,\\s*([+-]?\\d*\\.?\\d+)/);
  const trv = tm ? { x: +tm[1], y: +tm[2] } : { x: 0, y: 0 };
  const ro = ws.get_origin_offset_in_pixels();
  sp.x = org[0] * ws.scale + ro[0] - trv.x;
  sp.y = org[1] * ws.scale + ro[1] - trv.y;
  const cp = sp.matrixTransform(ctm);
  const hx = Math.round(cp.x), hy = Math.round(cp.y);
  const expH = pointOf(hx, hy);
  const p6 = await pasteAt(hx, hy);
  ok(near(p6, expH, 2.5), '悬停在已有积木原位粘贴被挤开: ' + JSON.stringify(p6 && p6.xy) + ' 期望 ' + JSON.stringify(expH));
  const snap = U.snapshot();
  ok(snap.paste.bumped >= 2 && snap.err === '', '粘贴计数/snapshot 异常: ' + JSON.stringify(snap));
  return JSON.stringify({ ok: fails.length === 0, fails });
})()`;

// 搜索结果跳转：目标在不同角色且该角色积木很多（触发加载遮罩）时，一次点击就应到位并高亮
const PROBE_UX_JUMP = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fails = [];
  const ok = (cond, msg) => { if (!cond) fails.push(msg); };
  const ws = Blockly.mainWorkspace;
  const U = window.__k4pUx;
  ok(!!U && U.snapshot().on, 'ux 未装载');
  if (!U) return JSON.stringify({ ok: false, fails });
  const inputs = Array.from(document.querySelectorAll('[class*="actor_item"] input'));
  const small = inputs.find((i) => i.value === '血条');
  ok(!!small, '找不到血条角色入口: ' + JSON.stringify(inputs.map((i) => i.value)));
  if (small) {
    const item = small.closest('[class*="actor_item"]') || small.parentElement;
    const img = item.querySelector('[class*="entity_img"]') || item;
    const r = img.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
      img.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, button: 0, buttons: type.indexOf('down') >= 0 ? 1 : 0 }));
    }
    for (let k = 0; k < 120; k++) { await sleep(250); if (ws.get_all_blocks().length === 118) break; }
  }
  ok(ws.get_all_blocks().length === 118, '切换到血条角色失败: ' + ws.get_all_blocks().length);
  const entry = document.querySelector('[class*="entry_btn_wrap"]');
  if (entry) entry.click();
  await sleep(450);
  const input = document.querySelector('[class*="header-input"] input');
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(input, '玩家移动');
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await sleep(180);
  const icon = document.querySelector('[class*="header-input"] [class*="search_icon"]') || document.querySelector('[class*="search_icon"]');
  icon.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  let rw = null;
  for (let k = 0; k < 200; k++) {
    await sleep(200);
    rw = document.querySelector('[class*="result_wrap"]');
    if (!rw) continue;
    const loading = rw.querySelector('[class*="loading--"]');
    const cards = rw.querySelectorAll('#search_result_item').length;
    const nores = rw.querySelectorAll('[class*="no_result_bg--"]').length;
    if (!loading && (cards > 0 || nores > 0)) { await sleep(200); break; }
  }
  const items = rw ? Array.from(rw.querySelectorAll('#search_result_item')) : [];
  ok(items.length > 0, '搜索结果为空或面板未出现');
  if (items.length) {
    const row = items.find((r) => (r.innerText || '').includes('定义函数')) || items[0];
    row.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window }));
    row.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window }));
    row.click();
    const armed = U.snapshot().jump;
    ok(armed.armed >= 1, '跨角色点击结果应进入延迟跳转等待: ' + JSON.stringify(armed));
    let def = null;
    for (let k = 0; k < 160; k++) {
      await sleep(250);
      try { def = ws.get_block_by_id('zngEmElZGDAPe8OLYJ3t'); } catch (e) {}
      if (def && ws.get_all_blocks().length === 7261) break;
    }
    await sleep(700);
    ok(!!def && ws.get_all_blocks().length === 7261, '第一次点击搜索结果后未切到目标角色/目标积木（等待超时）: ' + ws.get_all_blocks().length);
    const js = U.snapshot().jump;
    ok(js.focused >= 1, '目标积木未执行聚焦: ' + JSON.stringify(js));
    if (def) {
      const r = def.svg_group.getBoundingClientRect();
      const sr = ws.get_parent_svg().getBoundingClientRect();
      ok(r.width > 0 && r.height > 0, '目标积木没有尺寸');
      ok(r.right > sr.left && r.left < sr.right && r.bottom > sr.top && r.top < sr.bottom,
        '目标积木没有滚动到视口内: ' + JSON.stringify([r.left, r.top, r.width, r.height]) + ' / ' + JSON.stringify([sr.left, sr.top, sr.width, sr.height]));
      const path = def.svg_path || def.svg_group.querySelector('.blocklyPath');
      const hl = !!(def.svg_group.querySelector('#globalSearchAnimation') || (path && path.getAttribute('filter')) || def.svg_group.getAttribute('filter'));
      ok(hl, '目标积木未加搜索高亮样式');
    }
  }
  const s = U.snapshot();
  ok(s.err === '', 'ux snapshot 异常：' + JSON.stringify(s));
  return JSON.stringify({ ok: fails.length === 0, fails });
})()`;

// 注释坐标稳定性：加载/重渲染/切角色回读都不应让注释漂移；独立注释不能被 workspace_to_json 丢掉
const PROBE_UX_COMMENT = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fails = [];
  const ok = (cond, msg) => { if (!cond) fails.push(msg); };
  const ws = Blockly.mainWorkspace;
  const b = ws.get_top_blocks().find((x) => x.type === 'start_on_click') || ws.get_top_blocks()[0];
  ok(!!b, '测试作品里找不到积木');
  if (!b) return JSON.stringify({ ok: false, fails });
  const bid = b.id;
  const near = (a, c, t) => Array.isArray(a) && Array.isArray(c) && Math.abs(a[0] - c[0]) <= t && Math.abs(a[1] - c[1]) <= t;
  const fire = (el, type, x, y, buttons) => el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, button: 0, buttons: buttons || 0 }));
  b.set_comment_text('cmt-pos');
  b.comment.init_svg();
  await sleep(200);
  const cm = b.comment;
  ok(!!cm, '块注释创建失败');
  if (!cm) return JSON.stringify({ ok: false, fails });
  const cid = cm.id;
  cm.set_relative_position([1000, 30]);
  cm.reposition();
  // 模拟加载/渲染中途块宽瞬时变化：旧逻辑会把 relative_position_ 改掉，新逻辑必须保持不动
  const realW = b.first_row_width || 150;
  b.first_row_width = 110;
  cm.reposition();
  b.first_row_width = realW;
  cm.reposition();
  b.render(false);
  await sleep(80);
  ok(near(Array.from(cm.relative_position_), [1000, 30], 0.01), '块宽瞬时变化后注释相对坐标被改动: ' + JSON.stringify(Array.from(cm.relative_position_)));
  // 拖动注释后位置变化、序列化一致
  const rel0 = Array.from(cm.relative_position_);
  const x0 = 400, y0 = 300;
  fire(cm.svg_group, 'mousedown', x0, y0, 1);
  await sleep(40);
  for (let i = 1; i <= 8; i++) { fire(document.body, 'mousemove', x0 + i * 12, y0 + i * 9, 1); await sleep(20); }
  fire(document.body, 'mouseup', x0 + 96, y0 + 72, 0);
  await sleep(350);
  ok(b.comment === cm, '拖动注释后注释对象被替换/重置');
  const rel1 = Array.from(cm.relative_position_);
  ok(rel1[0] - rel0[0] > 40, '拖动注释没有移动: ' + JSON.stringify([rel0, rel1]));
  const json = Blockly.json.workspace_to_json(ws);
  ok(!!json.comments[cid] && near(json.comments[cid].location, rel1, 0.01), 'workspace_to_json 里注释位置不是拖后的值: ' + JSON.stringify(json.comments[cid] && json.comments[cid].location));
  // 拖动带注释的积木：注释应跟着积木走，相对坐标不应变形
  {
    const p0 = Array.from(b.get_relative_to_surface_xy());
    const c0 = Array.from(cm.get_relative_to_surface_xy());
    const rr = b.svg_group.getBoundingClientRect();
    const bx = rr.left + 30, by = rr.top + 20;
    const bh = document.elementFromPoint(bx, by);
    fire(bh || b.svg_group, 'mousedown', bx, by, 1);
    await sleep(40);
    for (let i = 1; i <= 8; i++) { fire(document.body, 'mousemove', bx + i * 15, by + i * 12, 1); await sleep(20); }
    fire(document.body, 'mouseup', bx + 120, by + 96, 0);
    await sleep(400);
    const p1 = Array.from(b.get_relative_to_surface_xy());
    const c1 = Array.from(cm.get_relative_to_surface_xy());
    const bd = [p1[0] - p0[0], p1[1] - p0[1]], cd = [c1[0] - c0[0], c1[1] - c0[1]];
    ok(Math.abs(bd[0]) > 30 && Math.abs(cd[0] - bd[0]) <= 2 && Math.abs(cd[1] - bd[1]) <= 2, '拖积木后注释没跟住积木: 块 ' + JSON.stringify(bd) + ' 注释 ' + JSON.stringify(cd));
    ok(near(Array.from(cm.relative_position_), rel1, 0.01), '拖积木后注释相对坐标变形: ' + JSON.stringify(Array.from(cm.relative_position_)) + ' 期望 ' + JSON.stringify(rel1));
  }
  // 拖动带注释的积木：注释应跟着积木走，相对坐标不应变形
  {
    const p0 = Array.from(b.get_relative_to_surface_xy());
    const c0 = Array.from(cm.get_relative_to_surface_xy());
    const rr = b.svg_group.getBoundingClientRect();
    const bx = rr.left + 30, by = rr.top + 20;
    const bh = document.elementFromPoint(bx, by);
    fire(bh || b.svg_group, 'mousedown', bx, by, 1);
    await sleep(40);
    for (let i = 1; i <= 8; i++) { fire(document.body, 'mousemove', bx + i * 15, by + i * 12, 1); await sleep(20); }
    fire(document.body, 'mouseup', bx + 120, by + 96, 0);
    await sleep(400);
    const p1 = Array.from(b.get_relative_to_surface_xy());
    const c1 = Array.from(cm.get_relative_to_surface_xy());
    const bd = [p1[0] - p0[0], p1[1] - p0[1]], cd = [c1[0] - c0[0], c1[1] - c0[1]];
    ok(Math.abs(bd[0]) > 30 && Math.abs(cd[0] - bd[0]) <= 2 && Math.abs(cd[1] - bd[1]) <= 2, '拖积木后注释没跟住积木: 块 ' + JSON.stringify(bd) + ' 注释 ' + JSON.stringify(cd));
    ok(near(Array.from(cm.relative_position_), rel1, 0.01), '拖积木后注释相对坐标变形: ' + JSON.stringify(Array.from(cm.relative_position_)) + ' 期望 ' + JSON.stringify(rel1));
  }
  // 独立（全局）注释也要能序列化
  const gc = ws.new_workspace_comment({ x: 300, y: 200 });
  gc.init_svg();
  await sleep(200);
  const gLoc = Array.from(gc.get_location());
  const j2 = Blockly.json.workspace_to_json(ws);
  ok(!!j2.comments[gc.id], 'workspace_to_json 丢了独立（全局）注释');
  // 重载工作区（模拟切角色回读文档）：块注释位置应保持拖后的值，独立注释也在
  ws.clear();
  Blockly.json.json_to_workspace(j2, ws);
  await sleep(900);
  const b1 = ws.get_block_by_id(bid);
  ok(!!(b1 && b1.comment), '重载后块注释不见了');
  const rel2 = b1 && b1.comment ? Array.from(b1.comment.relative_position_) : null;
  ok(near(rel2, rel1, 0.5), '重载后注释位置回退/漂移: ' + JSON.stringify(rel2) + ' 期望 ' + JSON.stringify(rel1));
  const g2 = ws.get_top_comments(false).find((c) => c.id === gc.id);
  ok(!!g2 && near(g2 ? Array.from(g2.get_location()) : null, gLoc, 0.5), '重载后独立注释丢失或位置变化: ' + JSON.stringify(g2 ? Array.from(g2.get_location()) : null));
  return JSON.stringify({ ok: fails.length === 0, fails });
})()`;

// 画板保存造型：多造型角色点「完成」时保存链路不应再出现与造型数成正比的长任务
const PROBE_UX_STYLESAVE = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fails = [];
  const ok = (cond, msg) => { if (!cond) fails.push(msg); };
  const items = Array.from(document.querySelectorAll('.actor_item--3CsCo'));
  const ti = items.find((el) => { const i = el.querySelector('input'); return i && i.value === 'mob显示'; }) || items[0];
  ok(!!ti, '找不到 mob显示 角色入口');
  if (!ti) return JSON.stringify({ ok: false, fails });
  const wrap = ti.querySelector('.entity_wrap') || ti;
  wrap.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window, clientX: 0, clientY: 0, button: 0 }));
  wrap.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window, clientX: 0, clientY: 0, button: 0 }));
  await sleep(3200);
  const spread = ti.querySelector('[class*="spread_icon"]');
  if (spread) { spread.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window })); spread.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window })); }
  await sleep(1000);
  const n = document.querySelectorAll('.style-item').length;
  ok(n === 67, '造型面板数量不对: ' + n);
  const sel = document.querySelector('.style_item_selected') || document.querySelector('.style-item');
  const icons = sel ? Array.from(sel.querySelectorAll('.icon--VXbNI')) : [];
  const ic = icons.find((el) => /bianji/.test(el.innerHTML)) || icons[1];
  ok(!!ic, '找不到画板编辑按钮');
  if (ic) ic.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window }));
  let w = null;
  for (let i = 0; i < 200; i++) { await sleep(50); w = document.getElementById('PaintEditorWrapper'); if (w && w.style.visibility !== 'hidden' && w.querySelector('canvas')) break; }
  ok(!!(w && w.querySelector('canvas')), '画板没打开');
  await sleep(2200);
  const btn = document.querySelector('button[data-report-click="画板-完成次数"]');
  ok(!!btn, '找不到画板完成按钮');
  const longs = [];
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) longs.push(Math.round(e.duration)); }).observe({ entryTypes: ['longtask'] }); } catch (e) {}
  const t0 = performance.now();
  let tHide = -1;
  if (btn) btn.click();
  for (let i = 0; i < 150; i++) { await sleep(20); w = document.getElementById('PaintEditorWrapper'); if (!w || w.style.visibility === 'hidden') { tHide = Math.round(performance.now() - t0); break; } }
  ok(tHide >= 0, '点击完成后画板未关闭: ' + tHide);
  await sleep(500);
  const worst = longs.length ? Math.max.apply(null, longs) : 0;
  ok(worst < 600, '保存造型仍有长任务: ' + worst + 'ms (all ' + JSON.stringify(longs) + ')');
  ok(!!Blockly.mainWorkspace && Blockly.mainWorkspace.get_all_blocks().length > 0, '保存后工作区异常');
  return JSON.stringify({ ok: fails.length === 0, fails, tHide, longs });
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

function run_case(name, work, scriptSrc, exe, readyExpr) {
  const sp = path.join(ROOT, '_tmp', '_t_' + name + '.js');
  fs.writeFileSync(sp, scriptSrc);
  const ed = path.join(ROOT, '_probe', 'ed.js');
  const r = spawnSync(process.execPath, [
    ed, '--nogpu', '--exe=' + exe, '--file=' + work, readyExpr ? '--ready=' + readyExpr : '--ready', '--settle=400', '--inject=' + sp,
  ], { cwd: ROOT, encoding: 'utf8', timeout: 150000 });
  if (r.error) { record('behave.' + name, false, String(r.error.message || r.error)); return; }
  const parsed = parse_probe_value((r.stdout || '') + (r.stderr || ''));
  if (parsed.parseErr) { record('behave.' + name, false, parsed.parseErr); return; }
  record('behave.' + name, !!parsed.ok, parsed.ok ? '' : (parsed.fails || []).join('；'));
}

// 拖动积木时吸附预览（插入标记）不能被 cull 按旧坐标隐藏
const PROBE_CULL_DRAG = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fails = [];
  const ok = (cond, msg) => { if (!cond) fails.push(msg); };
  const ws = Blockly.mainWorkspace;
  window.__k4pCull.minBlocks = 0;
  window.__k4pCull.kick();
  // 探针默认最小化窗口，rAF 只有十几 Hz；裁剪还要等 every=6 的节流，等久一点
  await sleep(1500);
  const snap0 = window.__k4pCull.snapshot();
  ok(snap0.applied, 'cull 未生效');
  const all = ws.get_all_blocks();
  const warp = all.find((b) => b.type === 'warp');
  const target = ws.get_block_by_id('k4pCullDragTarget001x');
  ok(!!warp && !!target, '测试积木缺失');
  if (!warp || !target) return JSON.stringify({ ok: false, fails });
  const c = ws.get_canvas(), m = c.getScreenCTM();
  const scr = (cn) => { const xy = cn.get_xy(); return { x: m.a * xy[0] + xy[1] * m.c + m.e, y: m.b * xy[0] + m.d * xy[1] + m.f }; };
  const vr = ws.get_parent_svg().getBoundingClientRect();
  const curXY = target.get_relative_to_surface_xy();
  target.move_by([(vr.left + vr.width * 0.68 - m.e) / m.a - curXY[0], (vr.top + vr.height * 0.72 - m.f) / m.d - curXY[1]]);
  window.__k4pCull.kick();
  await sleep(250);
  const wr = warp.svg_group.getBoundingClientRect();
  const sx = wr.left + 40, sy = wr.top + 16;
  const wn = scr(warp.next_connection), tp = scr(target.previous_connection);
  const tx = sx + (tp.x - wn.x), ty = sy + (tp.y - wn.y);
  const fire = (el, type, x, y, buttons) => el.dispatchEvent(new MouseEvent(type, {
    bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, button: 0, buttons: buttons,
  }));
  fire(warp.svg_group, 'mousedown', sx, sy, 1);
  for (let i = 1; i <= 12; i++) {
    fire(document.body, 'mousemove', Math.round(sx + (tx - sx) * i / 12), Math.round(sy + (ty - sy) * i / 12), 1);
    await sleep(15);
  }
  window.__k4pCull.kick();
  await sleep(150);
  const markers = ws.get_all_blocks().filter((b) => b.is_insertion_marker && b.is_insertion_marker());
  const used = markers.find((b) => b.svg_group.getAttribute('visibility') === 'visible' && b.svg_group.getBoundingClientRect().width > 0);
  ok(!!used, '吸附预览未出现（可见的插入标记不存在）');
  if (used) {
    const el = used.svg_group;
    const cs = getComputedStyle(el);
    ok(el.style.display !== 'none' && el.getAttribute('data-k4pcull') !== '1' && cs.display !== 'none', '吸附预览被裁剪隐藏');
    ok(getComputedStyle(target.svg_group).display !== 'none', '被吸附的目标积木被裁剪隐藏');
  }
  const snap1 = window.__k4pCull.snapshot();
  const buildsAtDrag = snap1.builds;
  fire(document.body, 'mouseup', tx, ty, 0);
  await sleep(300);
  const snap2 = window.__k4pCull.snapshot();
  ok(!ws.get_all_blocks().some((b) => b.is_insertion_marker && b.is_insertion_marker()), '松手后插入标记未清理');
  ok(snap2.builds > buildsAtDrag || snap2.blocks === ws.get_all_blocks().length, '松手后未重建裁剪表');
  return JSON.stringify({ ok: fails.length === 0, fails });
})()`;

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
  if (!opt.only || opt.only.some((n) => n.indexOf('vsel') === 0 || n === 'mut_lgv' || n === 'ux_wheel')) {
    try {
      vselWork = ensure_vsel_work();
      record('behave.vsel-work', true, path.basename(vselWork));
    } catch (e) {
      record('behave.vsel-work', false, String(e.message || e));
    }
  }
  let cullWork = '';
  if (!opt.only || opt.only.includes('cull_drag')) {
    try {
      cullWork = ensure_cull_work();
      record('behave.cull-work', true, path.basename(cullWork));
    } catch (e) {
      record('behave.cull-work', false, String(e.message || e));
    }
  }
  let uxJumpWork = '';
  if (!opt.only || opt.only.includes('ux_jump')) {
    try {
      uxJumpWork = ensure_ux_jump_work();
      record('behave.ux-jump-work', true, path.basename(uxJumpWork));
    } catch (e) {
      record('behave.ux-jump-work', false, String(e.message || e));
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
    { name: 'sbar_zoom', work: path.join(ROOT, '_probe', 'chipmunk2d.bcm4'), src: PROBE_SBAR_ZOOM },
    { name: 'mut_lgv', work: vselWork, src: PROBE_MUT_LGV },
    { name: 'cull_drag', work: cullWork, src: PROBE_CULL_DRAG },
    { name: 'ux_flyout', work: path.join(ROOT, '_probe', 'var3.bcm4'), src: PROBE_UX_FLYOUT },
    { name: 'ux_rename', work: path.join(ROOT, '_probe', 'var3.bcm4'), src: PROBE_UX_RENAME },
    { name: 'ux_paste', work: path.join(ROOT, '_probe', 'var3.bcm4'), src: PROBE_UX_PASTE },
    { name: 'ux_wheel', work: vselWork, src: PROBE_UX_WHEEL },
    {
      name: 'ux_jump', work: uxJumpWork, src: PROBE_UX_JUMP,
      ready: "(function(){try{var ws=Blockly.mainWorkspace;if(!ws||!ws.get_all_blocks)return 'WAIT';var n=ws.get_all_blocks().length;return n>=7000?'DONE':'WAIT'}catch(e){return 'WAIT'}})()",
    },
    { name: 'ux_comment', work: path.join(ROOT, '_probe', 'var3.bcm4'), src: PROBE_UX_COMMENT },
    {
      name: 'ux_stylesave', work: path.join(ROOT, '_probe', 'petal_only.bcm4'), src: PROBE_UX_STYLESAVE,
      ready: "(function(){try{var ws=Blockly.mainWorkspace;if(!ws||!ws.get_all_blocks)return 'WAIT';var lw=document.querySelector('#kitten-loader-wrap');if(lw&&getComputedStyle(lw).display!=='none')return 'WAIT';return ws.get_all_blocks().length>=3000?'DONE':'WAIT'}catch(e){return 'WAIT'}})()",
    },
  ];
  for (const c of cases) {
    if (opt.only && !opt.only.includes(c.name)) continue;
    if (!c.work || !fs.existsSync(c.work)) { record('behave.' + c.name, false, '缺测试作品：' + (c.work || '?')); continue; }
    run_case(c.name, c.work, c.src, exe, c.ready);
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
