/* k4p-ux：几处操作体验修复（配合 tools/patch_editor.js 的 ux 步骤）
 *
 * 1) 触控板惯性滚动不串台、不「带速」：
 *    - 滚轮在某个可滚动区域滑到顶/底后，后续惯性事件被吞掉，直到停手（>140ms 无轮事件）或反向再推；
 *    - 惯性途中如果滚动目标变了（典型：在下拉列表里滑到底选中一项，菜单关闭后剩余的惯性事件落到积木区），
 *      同样吞掉，不会带着余速去滚积木区；
 *    - 覆盖积木区（含 Shift 横滚与 Ctrl 缩放不拦截）、积木栏飞窗、原生 overflow 滚动容器、
 *      PerfectScrollbar 下拉面板（.ps，实际是 overflow:hidden + JS 改 scrollTop）。
 *
 * 2) 变量 / 列表积木栏顶部面板的 foreignObject 命中区：
 *    面板的 foreignObject 被放大了 1.111 倍（抵消飞窗 0.9 缩放），但里面 HTML 只有 1 倍大，
 *    多出来的透明区域会挡住正下方的第一个积木（获取列表 / 获取变量）。在首次打开分类时，
 *    这个 foreignObject 还排在积木后面（后绘制、后命中），点积木中心会点到 foreignObject 上，
 *    看起来「积木没判定、抓不起来」，重开一次分类（积木被重新挂到后面）才好。
 *    做法：foreignObject 自身 pointer-events:none，真正的 HTML 根元素恢复 pointer-events:auto，
 *    命中区缩回可见面板，积木正常可抓，面板按钮/拖动排序照常。
 *
 * 3) 搜索结果跳转：bundle 的 decide_jump 在切换角色的异步加载期间就去找积木（找不到 → 跳转丢失，
 *    需要再点一次）。本脚本提供 window.__k4pJumpWhenReady(blockId, focusFn, dispatchFn)：
 *    先登记，再触发角色切换；等目标积木真的出现在工作区后执行 focusFn
 *    （加载大角色时正好在加载遮罩消失后跳到位；用定时器轮询，窗口最小化也不受影响），连续点其它结果会取消上一次等待。
 *
 * 4) 函数头拖动后松手弹重命名：bundle 的 procedures_2_defnoreturn 名称字段在 mouseup 上弹重命名框；
 *    这是 bundle 里的一行判断（见 UX_EDITS），拖动过就跳过，未移动的普通点击仍然进入重命名。
 *
 * 5) Ctrl+V 粘贴位置：刚复制的积木默认在鼠标位置生成（与右键「粘贴」同一套坐标换算），
 *    不再检查落点是否和已有积木/连接重叠而往右下推；连续按 Ctrl+V（鼠标没动、剪贴板没变）时
 *    按原逻辑的步长（SNAP_RADIUS, 2×SNAP_RADIUS）向右下偏移，撤销/拖走后剪掉对应记录。
 *    bundle 的 _paste 在 n=true 且没给位置时调 __k4pPastePos，放置后调 __k4pPasteDone。
 *
 * 关掉：地址栏加 ?k4p_ux=0，或 localStorage.k4p_ux='0' 后重启。
 * 状态：window.__k4pUx.snapshot() → {on, wheel, jump, paste, err}
 */
(function () {
  'use strict';
  if (window.__k4pUx) return;

  var R = (window.__k4pUx = {
    on: true,
    wheel: { total: 0, swallowed: 0, edge: 0, ctxSwitch: 0, reversed: 0 },
    jump: { armed: 0, focused: 0, cancelled: 0, timeout: 0 },
    paste: { placed: 0, bumped: 0, fallback: 0 },
    err: '',
  });
  R.snapshot = function () {
    return {
      on: R.on,
      wheel: {
        total: R.wheel.total, swallowed: R.wheel.swallowed, edge: R.wheel.edge,
        ctxSwitch: R.wheel.ctxSwitch, reversed: R.wheel.reversed,
      },
      jump: {
        armed: R.jump.armed, focused: R.jump.focused,
        cancelled: R.jump.cancelled, timeout: R.jump.timeout,
      },
      paste: { placed: R.paste.placed, bumped: R.paste.bumped, fallback: R.paste.fallback },
      err: R.err,
    };
  };
  try {
    if (/[?&]k4p_ux=0/.test(String(location.search || ''))) R.on = false;
    if (localStorage.getItem('k4p_ux') === '0') R.on = false;
  } catch (e) {}
  // bundle 里的改动（函数头拖动判断等）看这个开关；脚本没装载时保持原行为以外的最小保护
  window.__k4pUxOn = R.on;
  if (!R.on) return;

  /* ---------------- 2) 变量 / 列表积木栏面板命中区 ---------------- */
  try {
    var st = document.createElement('style');
    st.id = 'k4p-ux-style';
    st.textContent =
      '.blocklyFlyout foreignObject{pointer-events:none !important;}' +
      '.blocklyFlyout foreignObject>*{pointer-events:auto !important;}';
    (document.head || document.documentElement).appendChild(st);
  } catch (e) {
    R.err = ('css:' + String((e && e.message) || e)).slice(0, 140);
  }

  function get_ws() {
    try {
      var B = window.Blockly;
      return (B && B.mainWorkspace) || null;
    } catch (e) { return null; }
  }
  function get_flyout(ws) {
    if (!ws) return null;
    try {
      return (ws.get_flyout && ws.get_flyout()) || ws.flyout_ || null;
    } catch (e) { return null; }
  }
  function el_of(node) {
    if (!node) return null;
    if (node.nodeType === 1) return node;
    return node.parentElement || null;
  }

  /* ---------------- 1) 滚轮惯性 / 边界重置 ---------------- */
  var GAP = 140; // 两次 wheel 间隔超过它视为新手势（触控板惯性事件约 16ms 一发）
  var train = { t: 0, dir: 0, ctx: null, killed: false };

  function same_ctx(a, b) {
    if (!a || !b) return !a && !b;
    return a.kind === b.kind && a.el === b.el;
  }

  function find_scroller(target) {
    var p = el_of(target);
    while (p && p !== document.documentElement) {
      if (p.nodeType === 1) {
        var cs;
        try { cs = window.getComputedStyle(p); } catch (e) { cs = null; }
        if (cs) {
          var cls = String((p.className && p.className.baseVal !== undefined ? p.className.baseVal : p.className) || '');
          var is_ps = /(^|\s)ps(\s|$)/.test(cls);
          var oy = cs.overflowY, ox = cs.overflowX;
          var y_scroll = (oy === 'auto' || oy === 'scroll' || (is_ps && oy === 'hidden')) &&
            p.scrollHeight > p.clientHeight + 1;
          var x_scroll = (ox === 'auto' || ox === 'scroll' || (is_ps && ox === 'hidden')) &&
            p.scrollWidth > p.clientWidth + 1;
          if (y_scroll || x_scroll) return { kind: 'native', el: p, y: y_scroll, x: x_scroll };
        }
      }
      p = p.parentElement;
    }
    return null;
  }

  function get_ctx(e) {
    var t = e && e.target;
    if (!t) return null;
    var ws = get_ws();
    if (ws) {
      var fl = get_flyout(ws);
      var flEl = fl && (fl.svg_group || (fl.get_svg_root && fl.get_svg_root()));
      if (flEl && flEl.contains && flEl.contains(t)) return { kind: 'flyout', el: flEl };
      var svg = null;
      try { svg = ws.get_parent_svg && ws.get_parent_svg(); } catch (err) {}
      if (svg && svg.contains && svg.contains(t)) return { kind: 'ws', el: svg };
    }
    var sc = find_scroller(t);
    if (sc) return sc;
    // 变量/列表下拉等 React 弹层（无滚动条时也认作 UI 区，避免惯性落到别处）
    var el = el_of(t);
    if (el && el.closest) {
      try {
        var w = el.closest('#kitten_widget');
        if (w) return { kind: 'ui', el: w };
      } catch (err2) {}
    }
    return null;
  }

  function can_scroll_native(ctx, e) {
    var el = ctx.el;
    var scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? (el.clientHeight || window.innerHeight || 800) : 1;
    var dx = (e.deltaX || 0) * scale, dy = (e.deltaY || 0) * scale;
    var ok = false;
    if (dx && ctx.x) {
      var maxX = el.scrollWidth - el.clientWidth;
      var nx = Math.max(0, Math.min(maxX, el.scrollLeft + dx));
      if (Math.abs(nx - el.scrollLeft) > 1.5) ok = true;
    }
    if (dy && ctx.y) {
      var maxY = el.scrollHeight - el.clientHeight;
      var ny = Math.max(0, Math.min(maxY, el.scrollTop + dy));
      if (Math.abs(ny - el.scrollTop) > 1.5) ok = true;
    }
    return ok;
  }

  function can_scroll_flyout(e) {
    var ws = get_ws();
    var fl = get_flyout(ws);
    if (!fl || !fl.get_metrics || !fl.scrollbar_) return false;
    try {
      var m = fl.get_metrics();
      if (!m) return false;
      var fw = fl.scrollbar_.workspace_;
      var cur = fw && fw.content_offset_by_view ? fw.content_offset_by_view[1] : 0;
      var next = fl.scrollbar_.constrain_target_pos ?
        fl.scrollbar_.constrain_target_pos(m.viewTop + (e.deltaY || 0)) : cur;
      return Math.abs(next - cur) > 0.01;
    } catch (err) {
      return false;
    }
  }

  function can_scroll_ws(e) {
    var ws = get_ws();
    if (!ws || !ws.get_metrics) return false;
    try {
      var m = ws.get_metrics();
      if (!m) return false;
      var mode = e.deltaMode === 1 ? 15 : 1;
      var dx = (e.deltaX || 0) * mode, dy = (e.deltaY || 0) * mode;
      var o = ws.scroll_xy[0] - dx, a = ws.scroll_xy[1] - dy;
      if (e.shiftKey && dx === 0) { o = ws.scroll_xy[0] - dy; a = ws.scroll_xy[1]; }
      var ne = Math.min(o, -m.contentLeft);
      ne = Math.max(ne, m.viewWidth - m.contentLeft - m.contentWidth);
      var nt = Math.min(a, -m.contentTop);
      nt = Math.max(nt, m.viewHeight - m.contentTop - m.contentHeight);
      var tx = -ne - m.contentLeft, ty = -nt - m.contentTop;
      var cur = ws.content_offset_by_view || [0, 0];
      return Math.abs(tx - cur[0]) > 0.01 || Math.abs(ty - cur[1]) > 0.01;
    } catch (err) {
      return false;
    }
  }

  function can_scroll(ctx, e) {
    if (!ctx) return true; // 未知区域不拦（交给默认行为）
    if (ctx.kind === 'native') return can_scroll_native(ctx, e);
    if (ctx.kind === 'ws') return can_scroll_ws(e);
    if (ctx.kind === 'flyout') return can_scroll_flyout(e);
    return false; // 'ui'：弹层没滚动条，滑不动
  }

  function swallow(e) {
    try { if (e.cancelable) e.preventDefault(); } catch (err) {}
    try { e.stopPropagation(); } catch (err) {}
    try { if (e.stopImmediatePropagation) e.stopImmediatePropagation(); } catch (err) {}
    R.wheel.swallowed++;
  }

  function on_wheel(e) {
    try {
      if (e.ctrlKey || e.metaKey) {
        // Ctrl+滚轮是画布缩放：不碰，并结束当前惯性串
        train.t = 0; train.ctx = null; train.killed = false; train.dir = 0;
        return;
      }
      var dx = e.deltaX || 0, dy = e.deltaY || 0;
      if (!dx && !dy) return;
      R.wheel.total++;
      var now = performance.now();
      var dir = Math.abs(dy) >= Math.abs(dx) ? (dy > 0 ? 1 : dy < 0 ? -1 : 0) : (dx > 0 ? 1 : -1);
      var fresh = now - train.t > GAP;
      train.t = now;
      var ctx = get_ctx(e);
      if (fresh) {
        train.ctx = ctx; train.killed = false; train.dir = dir;
      } else if (train.killed) {
        // 已经滑到边界或在惯性中换了地方：继续吞，直到停手；同区域反向推视为新手势
        if (dir && train.dir && dir === -train.dir && ctx && same_ctx(train.ctx, ctx)) {
          train.killed = false; train.dir = dir; R.wheel.reversed++;
        } else {
          swallow(e);
          return;
        }
      } else if (!same_ctx(train.ctx, ctx)) {
        // 惯性事件落到了另一个滚动区域（如下拉关闭后落到积木区）
        train.killed = true;
        R.wheel.ctxSwitch++;
        swallow(e);
        return;
      } else if (dir && train.dir && dir === -train.dir) {
        train.dir = dir;
      }
      if (!ctx) return;
      if (!can_scroll(ctx, e)) {
        train.killed = true;
        R.wheel.edge++;
        swallow(e);
        return;
      }
    } catch (err) {
      R.err = ('wheel:' + String((err && err.message) || err)).slice(0, 140);
    }
  }
  try {
    window.addEventListener('wheel', on_wheel, { capture: true, passive: false });
  } catch (err) {
    R.err = ('wheel-listen:' + String((err && err.message) || err)).slice(0, 140);
  }

  /* ---------------- 4) Ctrl+V 粘贴在鼠标位置 + 连续粘贴右下偏移 ---------------- */
  var last_mouse = null;
  function note_mouse(e) {
    try {
      if (e && typeof e.clientX === 'number' && typeof e.clientY === 'number' &&
          (e.clientX !== 0 || e.clientY !== 0 || e.type === 'mousemove')) {
        last_mouse = { x: e.clientX, y: e.clientY };
      }
    } catch (err) {}
  }
  ['mousemove', 'mousedown', 'pointermove', 'pointerdown', 'wheel'].forEach(function (ty) {
    try { window.addEventListener(ty, note_mouse, true); } catch (err) {}
  });

  function svg_translate(svg) {
    var s = '';
    try { s = (svg.style && (svg.style.transform || svg.style.webkitTransform)) || ''; } catch (err) {}
    if (!s) s = svg.getAttribute('transform') || '';
    var m = s.match(/translate\(\s*([+-]?\d*\.?\d+)[^,]*,\s*([+-]?\d*\.?\d+)/);
    return m ? { x: Number(m[1]) || 0, y: Number(m[2]) || 0 } : { x: 0, y: 0 };
  }

  // 最近一次鼠标客户区坐标 → 粘贴用的工作区坐标（与官方右键「粘贴」同一套换算）
  function mouse_to_paste_point(ws) {
    if (!last_mouse || !ws) return null;
    var svg = ws.get_parent_svg && ws.get_parent_svg();
    if (!svg || !ws.utils || !ws.utils.mouse_to_svg) return null;
    var p = ws.utils.mouse_to_svg({ clientX: last_mouse.x, clientY: last_mouse.y }, svg, ws.get_inverse_screen_ctm());
    var r = ws.get_origin_offset_in_pixels();
    var tr = svg_translate(svg);
    var sc = ws.scale || 1;
    var pt = { x: (p.x + tr.x - r[0]) / sc, y: (p.y + tr.y - r[1]) / sc };
    // 鼠标在画布可见范围外（侧栏 / 积木栏）时，把落点夹回可见区，别粘到视野外
    try {
      var sr = svg.getBoundingClientRect();
      var tl = ws.utils.mouse_to_svg({ clientX: sr.left, clientY: sr.top }, svg, ws.get_inverse_screen_ctm());
      var br = ws.utils.mouse_to_svg({ clientX: sr.right, clientY: sr.bottom }, svg, ws.get_inverse_screen_ctm());
      var minX = (Math.min(tl.x, br.x) + tr.x - r[0]) / sc, maxX = (Math.max(tl.x, br.x) + tr.x - r[0]) / sc;
      var minY = (Math.min(tl.y, br.y) + tr.y - r[1]) / sc, maxY = (Math.max(tl.y, br.y) + tr.y - r[1]) / sc;
      var pad = 8;
      if (pt.x < minX + pad) pt.x = minX + pad;
      if (pt.y < minY + pad) pt.y = minY + pad;
      if (pt.x > maxX - pad * 6) pt.x = maxX - pad * 6;
      if (pt.y > maxY - pad * 6) pt.y = maxY - pad * 6;
    } catch (err) {}
    return pt;
  }

  var paste_state = null;
  function paste_sig(xml) {
    try {
      // 每次 paste 都会给积木重新生成 id，签名里去掉
      return String((xml && xml.outerHTML) || xml || '').replace(/\s(?:id|def_id|block_group_id|group_id)="[^"]*"/g, '');
    } catch (err) { return ''; }
  }
  function paste_xy(block) {
    try {
      var xy = block && block.get_relative_to_surface_xy && block.get_relative_to_surface_xy();
      return xy ? [Number(xy[0]), Number(xy[1])] : null;
    } catch (err) { return null; }
  }
  function paste_block_gone(ws, it) {
    var b = null;
    try { b = ws.get_block_by_id ? ws.get_block_by_id(it.id) : null; } catch (err) {}
    if (!b || b.disposed) return true;
    var xy = paste_xy(b);
    return !xy || Math.abs(xy[0] - it.x) > 2 || Math.abs(xy[1] - it.y) > 2;
  }

  // bundle _paste：n=true（Ctrl+V）且没给位置时调用；返回落点（工作区坐标），null = 退回官方默认落点
  window.__k4pPastePos = function (ws, xml) {
    try {
      var pt = mouse_to_paste_point(ws);
      if (!pt) { R.paste.fallback++; return null; }
      var sig = paste_sig(xml);
      var step = 48; // 官方 SNAP_RADIUS
      try {
        var sr = ws.theme && ws.theme.blink_params && ws.theme.blink_params.SNAP_RADIUS;
        if (typeof sr === 'number' && sr > 0) step = sr;
      } catch (err) {}
      var st = paste_state;
      var same = st && st.ws === ws && st.sig === sig &&
        Math.abs(pt.x - st.bx) <= 1.5 && Math.abs(pt.y - st.by) <= 1.5;
      if (!same) st = paste_state = { ws: ws, sig: sig, bx: pt.x, by: pt.y, items: [], pending: false };
      // 只认自己这一串连续粘贴：被撤销/拖走的尾巴剪掉；第一块都动了就整串重来（原逻辑里落点空了）
      while (st.items.length && paste_block_gone(ws, st.items[st.items.length - 1])) st.items.pop();
      if (st.items.length && paste_block_gone(ws, st.items[0])) st.items = [];
      var k = st.items.length;
      st.pending = true;
      R.paste.placed++;
      if (k > 0) R.paste.bumped++;
      return { x: pt.x + k * step, y: pt.y + 2 * k * step };
    } catch (err) {
      R.err = ('paste-pos:' + String((err && err.message) || err)).slice(0, 140);
      return null;
    }
  };
  // bundle _paste：真正放好后记账（id + 实际坐标），下一次连续粘贴据此往后排
  window.__k4pPasteDone = function (ws, block, pos) {
    try {
      var st = paste_state;
      if (!st || st.ws !== ws || !st.pending || !block) return;
      st.pending = false;
      var xy = paste_xy(block) || [pos.x, pos.y];
      st.items.push({ id: block.id, x: xy[0], y: xy[1] });
    } catch (err) {
      R.err = ('paste-done:' + String((err && err.message) || err)).slice(0, 140);
    }
  };

  /* ---------------- 3) 搜索结果等目标积木就绪后再跳转 ---------------- */
  var jump_cancel = null;
  window.__k4pJumpWhenReady = function (blockId, focusFn, dispatchFn) {
    if (jump_cancel) {
      try { jump_cancel(); } catch (e) {}
      jump_cancel = null;
    }
    var done = false, timer = 0;
    function cleanup() {
      if (timer) { clearTimeout(timer); timer = 0; }
    }
    function cancel() {
      if (done) return;
      done = true;
      cleanup();
      if (jump_cancel === cancel) jump_cancel = null;
      R.jump.cancelled++;
    }
    function finish() {
      if (done) return;
      var ws = get_ws();
      if (!ws || !ws.get_block_by_id || !ws.get_block_by_id(blockId)) return;
      done = true;
      cleanup();
      if (jump_cancel === cancel) jump_cancel = null;
      R.jump.focused++;
      try { focusFn && focusFn(); } catch (e) {
        R.err = ('jump:' + String((e && e.message) || e)).slice(0, 140);
      }
    }
    jump_cancel = cancel;
    R.jump.armed++;
    var t0 = performance.now();
    function tick() {
      timer = 0;
      if (done) return;
      finish();
      if (done) return;
      if (performance.now() - t0 > 30000) {
        R.jump.timeout++;
        cancel();
        return;
      }
      timer = setTimeout(tick, 16);
    }
    try { dispatchFn && dispatchFn(); } catch (e) {
      R.err = ('jump-dispatch:' + String((e && e.message) || e)).slice(0, 140);
    }
    // 派发后立刻查一次（同步切工作区的情况），否则每 16ms 等目标积木出现
    finish();
    if (!done) timer = setTimeout(tick, 16);
  };

  console.log('[k4p] ux 已装载');
})();
