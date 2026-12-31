/* k4p-cull：积木视口裁剪
 *
 * 只在「一个角色积木特别多」时生效（默认 >= 300 块）。
 * 积木的 <g> 是按堆叠嵌套的：一个顶层块的 <g> 里装着它整条链。
 * 这里先一遍 DFS 把每块的画布坐标/宽高缓存成扁平表，之后每轮只做算术 + 必要的 display 切换，
 * 视口外（留 0.5 屏余量）的块整棵子树 display:none —— 浏览器不再为它排版/绘制。
 *
 * 裁剪判定用「子树包围盒」：build 时算出每块及其所有后代在画布坐标里的总范围（subMinX/Max…）。
 * 只要整棵子树都在视口（含余量）之外，不管父块在视口的哪一侧（上/左/下/右），都能整枝 display:none。
 * （旧做法只敢收「在视口下/右」的子树，在视口上/左的整列/整链永远收不掉。）
 * 子树里只要还有一点可能进视口的，这层节点就不能隐藏（隐藏父节点会连同可见子孙一起藏掉）。
 *
 * 重建时机：不再对 pointerup/keyup 无脑 dirty。
 *   - 通过 workspace.add_change_listener 只听会改几何/结构的事件（create/delete/change/move/end_drag…），
 *     忽略纯 UI 事件（选中/点击/缩放/滚动条/分类切换…）；
 *   - 指针按下期间收到变化事件先记 pending，抬起后统一重建（拖动过程中不逐帧重建）；
 *   - pointerup/keyup 做一次轻量校验 verifyLight：只比对块数、每块的 transform 字符串、宽高、父节点，
 *     发现变化才 dirty；普通点击/平移松手不再白重建坐标表。
 *   - 另有每 30 帧一次的块数兜底（事件被禁用时，例如切换角色整份 load）。
 *
 * 不改积木对象、不改连接、不改序列化结果。
 * 关掉：?k4p_cull=0 或 localStorage.k4p_cull='0'
 */
(function () {
  'use strict';
  if (window.__k4pCull) return;

  var R = {
    applied: false,
    on: true,
    margin: 0.5,
    minBlocks: 300,
    every: 6,
    passes: 0,
    hidden: 0,
    shown: 0,
    lastMs: 0,
    buildMs: 0,
    blocks: 0,
    verifyMs: 0,
    verifyCount: 0,
    builds: 0,
    err: '',
  };
  R.snapshot = function () {
    return {
      on: R.on, applied: R.applied, blocks: R.blocks, hidden: R.hidden, shown: R.shown,
      passes: R.passes, lastMs: R.lastMs, buildMs: R.buildMs, every: R.every, err: R.err,
      verifyMs: R.verifyMs, verifyCount: R.verifyCount, builds: R.builds,
    };
  };
  R.off = function () { R.on = false; showAll(); };
  R.kick = function () { dirty = true; };
  R.verify = function () { verifyLight(); };
  window.__k4pCull = R;

  try {
    if (/[?&]k4p_cull=0/.test(String(location.search || ''))) R.on = false;
    if (localStorage.getItem('k4p_cull') === '0') R.on = false;
  } catch (e) {}

  var ws = null, canvas = null, svg = null;
  var flat = null;
  var count = -1;
  var bCount = -1; // build 时的 blockDB_.size（轻量校验用，O(1) 查增删）
  var sig = '';
  var tick = 0;
  var dirty = true;
  var hooked = null;

  var RE_M = /matrix\(\s*(-?[\d.eE+-]+)[ ,]+(-?[\d.eE+-]+)[ ,]+(-?[\d.eE+-]+)[ ,]+(-?[\d.eE+-]+)[ ,]+(-?[\d.eE+-]+)[ ,]+(-?[\d.eE+-]+)\s*\)/;
  var RE_T = /translate\(\s*(-?[\d.eE+-]+)[ ,]+(-?[\d.eE+-]+)/;

  // 这些事件类型不会改积木几何/结构，忽略（UIEventType + 非几何事件）
  var IGNORE = {
    ui: 1, selected: 1, commentOpen: 1, click: 1, stackclick: 1,
    horizontalScrollbarSet: 1, verticalScrollbarSet: 1, warningOpen: 1, scale: 1,
    flyoutShow: 1, categoryWillChange: 1, category: 1,
    simplifiedCommentEdit: 1, simplifiedCommentDelete: 1, simplifiedCommentSelect: 1,
    FieldFocusChange: 1, contextMenuOpen: 1, context_menu_option: 1, drag_area_change: 1,
  };

  function pick() {
    var B = window.Blockly;
    if (!B || !B.mainWorkspace) return false;
    var w = B.mainWorkspace;
    if (ws === w && canvas) return true;
    if (!w.get_canvas || !w.get_parent_svg) return false;
    var c = null;
    try { c = w.get_canvas(); } catch (e) { return false; }
    if (!c) return false;
    ws = w;
    canvas = c;
    svg = w.get_parent_svg();
    count = -1;
    bCount = -1;
    sig = '';
    dirty = true;
    hook_ws();
    return true;
  }

  function hook_ws() {
    if (!ws || hooked === ws) return;
    hooked = ws;
    if (ws.add_change_listener) {
      try { ws.add_change_listener(on_change); } catch (e) {}
    }
  }

  var dragBlock = false; // 正在拖动积木（含从积木栏拖出）：冻结裁剪，等松手再重建
  function gestureBlockDrag() {
    try {
      if (!ws) return false;
      var g = ws.current_gesture_;
      if (g && g.is_dragging_block) return true;
      var fl = ws.get_flyout ? ws.get_flyout() : ws.flyout_;
      var fg = fl && fl.current_gesture_;
      if (fg && fg.is_dragging_block) return true;
    } catch (e) {}
    return false;
  }
  function on_change(e) {
    var t = e && e.type;
    if (t === 'start_drag') dragBlock = true;
    else if (t === 'end_drag') { dragBlock = false; dirty = true; }
    if (t && IGNORE[t]) return;
    if (down) { pending = true; return; }
    dirty = true;
  }

  function isBlockEl(el) {
    if (el.__k4pB) return true;
    var cl = el.getAttribute && el.getAttribute('class');
    return !!(cl && cl.indexOf('blocklyDraggable') >= 0);
  }

  function showAll() {
    if (!canvas) return;
    var els = canvas.querySelectorAll('[data-k4pcull]');
    for (var i = 0; i < els.length; i++) {
      els[i].style.display = '';
      els[i].removeAttribute('data-k4pcull');
    }
    if (flat) for (var j = 0; j < flat.length; j++) { flat[j].hid = false; flat[j].pruned = false; }
    R.hidden = 0;
  }

  function build() {
    var all = null;
    try { all = ws.get_all_blocks(); } catch (e) { return false; }
    if (!all) return false;
    for (var i = 0; i < all.length; i++) {
      var elb = all[i].svg_group;
      if (elb) elb.__k4pB = all[i];
    }
    count = all.length;
    R.blocks = count;
    R.builds++;

    var t0 = performance.now();
    flat = [];
    var roots = canvas.children;
    for (var r = 0; r < roots.length; r++) walkBuild(roots[r], 0, 0, -1);
    // 子树包围盒：节点加入时先填自己的范围，这里倒序把子节点范围并进父节点（DFS 先序，倒序保证子孙先并完）
    for (var j = flat.length - 1; j >= 0; j--) {
      var it = flat[j];
      var p = it.pid;
      if (p >= 0) {
        var pa = flat[p];
        if (it.subMinX < pa.subMinX) pa.subMinX = it.subMinX;
        if (it.subMinY < pa.subMinY) pa.subMinY = it.subMinY;
        if (it.subMaxX > pa.subMaxX) pa.subMaxX = it.subMaxX;
        if (it.subMaxY > pa.subMaxY) pa.subMaxY = it.subMaxY;
      }
    }
    bCount = -1;
    try { bCount = ws.blockDB_ ? ws.blockDB_.size : -1; } catch (e) {}
    R.buildMs = +(performance.now() - t0).toFixed(1);
    return true;
  }

  function walkBuild(el, x, y, pid) {
    var t = el.getAttribute('transform');
    if (t) {
      var mm = RE_M.exec(t);
      if (mm) { x += +mm[5]; y += +mm[6]; }
      else {
        var tt = RE_T.exec(t);
        if (tt) { x += +tt[1]; y += +tt[2]; }
      }
    }
    var b = el.__k4pB;
    // 插入标记（拖动时的吸附预览块）不进裁剪表：它在拖动过程中创建/移动/隐藏，坐标都是瞬时的；
    // 一旦按旧坐标被 display:none，就会连它下面临时挂着的目标积木一起藏掉。
    // 这里不登记标记本身，但继续带着它的偏移走进子树，保证目标积木仍被正常覆盖/显示。
    if (b && b.is_insertion_marker && b.is_insertion_marker()) {
      var mk = el.children;
      for (var m = 0; m < mk.length; m++) if (isBlockEl(mk[m])) walkBuild(mk[m], x, y, pid);
      return;
    }
    var w = (b && b.width) || 0;
    var h = (b && b.height) || 0;
    var i = flat.length;
    flat.push({
      el: el, b: b || null, x: x, y: y, pid: pid,
      w: w, h: h,
      subMinX: x, subMinY: y, subMaxX: x + w, subMaxY: y + h,
      tf: t, pn: el.parentNode,
      hid: el.style.display === 'none' && el.getAttribute('data-k4pcull') === '1',
      pruned: false,
    });
    var ks = el.children;
    for (var k = 0; k < ks.length; k++) if (isBlockEl(ks[k])) walkBuild(ks[k], x, y, i);
  }

  // 轻量校验：只做 O(n) 的字符串/数值比较（不解析、不重建），发现块数/位置/宽高/父节点变化才 dirty
  function verifyLight() {
    if (!flat || !ws || !canvas || dirty) return;
    if (count < R.minBlocks) return;
    var t0 = performance.now();
    R.verifyCount++;
    var bad = false;
    try {
      if (bCount >= 0 && ws.blockDB_ && ws.blockDB_.size !== bCount) bad = true;
      if (!bad) {
        for (var i = 0; i < flat.length; i++) {
          var it = flat[i], el = it.el;
          var b = it.b;
          if (b && ((b.width || 0) !== it.w || (b.height || 0) !== it.h)) { bad = true; break; }
          if (el.parentNode !== it.pn) { bad = true; break; }
          if (el.getAttribute('transform') !== it.tf) { bad = true; break; }
        }
      }
    } catch (e) { bad = true; }
    R.verifyMs = +(performance.now() - t0).toFixed(1);
    if (bad) dirty = true;
  }

  function run() {
    var m = canvas.getScreenCTM();
    if (!m) return;
    var box = svg.getBoundingClientRect();
    if (!box.width || !box.height) return;
    var padX = box.width * R.margin;
    var padY = box.height * R.margin;
    var L = box.left - padX, Rt = box.right + padX;
    var T = box.top - padY, Bt = box.bottom + padY;
    var hidden = 0, shown = 0;
    var n = flat.length;
    var simple = !m.b && !m.c;

    for (var i = 0; i < n; i++) {
      var it = flat[i];
      // 父级已经整枝收掉，子节点不用再看
      if (it.pid >= 0 && flat[it.pid].pruned) continue;

      var sx1, sy1, sx2, sy2;
      if (simple) {
        sx1 = m.a * it.subMinX + m.e; sx2 = m.a * it.subMaxX + m.e;
        sy1 = m.d * it.subMinY + m.f; sy2 = m.d * it.subMaxY + m.f;
        if (sx1 > sx2) { var tx = sx1; sx1 = sx2; sx2 = tx; }
        if (sy1 > sy2) { var ty = sy1; sy1 = sy2; sy2 = ty; }
      } else {
        // 一般矩阵（工作区实际不会旋转，留个兜底）：取四个角的最值
        var c1x = m.a * it.subMinX + m.c * it.subMinY + m.e;
        var c2x = m.a * it.subMaxX + m.c * it.subMinY + m.e;
        var c3x = m.a * it.subMinX + m.c * it.subMaxY + m.e;
        var c4x = m.a * it.subMaxX + m.c * it.subMaxY + m.e;
        var c1y = m.b * it.subMinX + m.d * it.subMinY + m.f;
        var c2y = m.b * it.subMaxX + m.d * it.subMinY + m.f;
        var c3y = m.b * it.subMinX + m.d * it.subMaxY + m.f;
        var c4y = m.b * it.subMaxX + m.d * it.subMaxY + m.f;
        sx1 = Math.min(c1x, c2x, c3x, c4x); sx2 = Math.max(c1x, c2x, c3x, c4x);
        sy1 = Math.min(c1y, c2y, c3y, c4y); sy2 = Math.max(c1y, c2y, c3y, c4y);
      }

      var el = it.el;
      // 整棵子树都在视口（含余量）之外 → 整枝收掉（不管父块在视口哪一侧）
      if (sx2 < L || sx1 > Rt || sy2 < T || sy1 > Bt) {
        if (!it.hid) {
          el.style.display = 'none';
          el.setAttribute('data-k4pcull', '1');
          it.hid = true;
        }
        it.pruned = true;
        hidden++;
        continue;
      }

      // 子树里有内容可能进视口：这层不能藏（藏了会把可见子孙一起藏掉）
      if (it.hid) {
        el.style.display = '';
        el.removeAttribute('data-k4pcull');
        it.hid = false;
        shown++;
      }
      it.pruned = false;
    }
    R.hidden = hidden;
    R.shown = shown;
  }

  function step() {
    if (!R.on) return;
    if (!pick()) return;
    // 拖动积木期间几何是瞬时的（插入标记、预览把目标栈偏移、被拖积木离开原树），
    // 裁剪表里的坐标已经不对， rebuild/run 都可能把正在吸附的预览积木错误藏掉 → 整体冻结，松手后重建。
    if (dragBlock || gestureBlockDrag()) return;

    if (dirty || !flat) {
      dirty = false;
      if (!build()) return;
    } else if (tick % 30 === 0) {
      var now = 0;
      try { now = ws.get_all_blocks().length; } catch (e) {}
      if (now !== count) dirty = true;
    }
    tick++;

    if (count < R.minBlocks) {
      if (count > 0) showAll();
      return;
    }

    // 平移可能落在 CSS transform 上（k4p 平移补丁），attribute 不再变化 → 两者都取
    var t = (canvas.style.transform || '') + '/' + (canvas.getAttribute('transform') || '');
    var s = t + '|' + (ws.scrollX | 0) + ',' + (ws.scrollY | 0) + '|' + count + '|' + (ws.scale || 1) + '|' + R.margin;
    if (s === sig && R.passes % 20 !== 0) return;
    // 平移节流：每次 toggle display 都会让 SVG 子树重新 layout，
    // 逐帧跟着平移反而拖慢（实测每帧更新 64ms/帧，每 6 帧 44ms）。留 0.5 屏余量，够缓冲。
    if (s !== sig && R.every > 1 && tick % R.every !== 0) return;
    sig = s;

    var t0 = performance.now();
    try {
      run();
      R.err = '';
    } catch (e) {
      R.err = String((e && e.message) || e).slice(0, 140);
    }
    R.lastMs = +(performance.now() - t0).toFixed(1);
    R.passes++;
    R.applied = true;
  }

  function loop() {
    try { step(); } catch (e) { R.err = String((e && e.message) || e).slice(0, 140); }
    requestAnimationFrame(loop);
  }

  // 指针按下期间不重建（拖动/编辑过程中逐帧重建太贵），期间收到变化事件先记 pending；
  // 抬起后：有 pending 就 dirty 重建，否则做一次轻量校验（普通点击、平移松手不重建）。
  var down = false;
  var pending = false;
  function release() {
    down = false;
    if (pending) { pending = false; dirty = true; }
    else if (dragBlock || gestureBlockDrag()) dirty = true;
    else verifyLight();
    if (dragBlock || gestureBlockDrag()) {
      // 兜底：正常情况下 mouseup 里的 end_drag 已经清掉 dragBlock；万一没收到也要解冻
      setTimeout(function () {
        if (dragBlock && !gestureBlockDrag()) { dragBlock = false; dirty = true; }
      }, 0);
    }
  }
  window.addEventListener('pointerdown', function () { down = true; }, true);
  window.addEventListener('pointerup', release, true);
  window.addEventListener('pointercancel', release, true);
  window.addEventListener('keyup', function (e) {
    // 输入框里打字不影响积木（字段值改动会走 change 事件）；避免每敲一个字都做一遍校验
    var tg = e && e.target, tn = tg && tg.tagName;
    if (tn === 'INPUT' || tn === 'TEXTAREA' || tn === 'SELECT') return;
    verifyLight();
  }, true);

  requestAnimationFrame(loop);
  console.log('[k4p] cull 已装载');
})();
