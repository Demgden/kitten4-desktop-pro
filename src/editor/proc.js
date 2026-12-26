/* k4p-proc：自定义积木（函数）积木栏优化 —— 函数按拼音排序 + 顶部搜索栏
 *
 * 症状：函数多起来以后，左侧「函数」分类的飞窗里，调用积木按创建时间排成一长串，
 *       没有搜索框，只能一块块翻着找要拖的那一个函数。
 *
 * 本脚本做两件事（配合 tools/patch_editor.js 的 proc 步骤）：
 *   1. 排序：bundle 里 get_all_procedures_xml 的排序比较器改成调用 window.__k4pProcCmp
 *      （底层用 Chromium 内置 ICU 的拼音排序 Collator('zh-CN-u-co-pinyin')，数字按大小，
 *       同名按创建时间；拿不到 Collator 时退回原创建时间顺序）。
 *   2. 搜索栏：等 Blockly 工具箱/飞窗创建后，把 flyout.show / hide 包一层：
 *      - 打开 PROCEDURE（函数）分类时，自己从分类回调拿 XML 列表（已按拼音排好），
 *        在飞窗顶部盖一个输入框（#content_blockly 里 position:fixed，对齐飞窗矩形），
 *        并把飞窗 padding_top 临时加高 46px，把积木整列让到搜索栏下面；
 *      - 输入关键字（支持中文输入法组合事件），按函数名「包含」过滤，只显示匹配的调用块
 *        （不显示定义/返回头块；无匹配时提示「没有匹配的函数」）；
 *      - 清空输入恢复完整列表（顶部定义/返回+分隔线 + 全部函数）；
 *      - 离开分类 / 关闭飞窗 / 拖走积木时收掉搜索栏并还原 padding_top、清空关键字。
 *
 * 只读分类回调给的 XML 节点，自己重新调 flyout.show(数组) 渲染；不改函数数据。
 * 关掉：?k4p_proc=0 或 localStorage.k4p_proc='0' 后重启（搜索栏与拼音排序都不生效）。
 * 状态：window.__k4pProc.snapshot() → {on, shows, filtered, err}
 */
(function () {
  'use strict';
  if (window.__k4pProc) return;

  var R = (window.__k4pProc = { on: true, shows: 0, filtered: 0, err: '' });
  R.snapshot = function () {
    return { on: R.on, shows: R.shows, filtered: R.filtered, err: R.err };
  };
  try {
    if (/[?&]k4p_proc=0/.test(String(location.search || ''))) R.on = false;
    if (localStorage.getItem('k4p_proc') === '0') R.on = false;
  } catch (e) {}
  if (!R.on) return;

  // 1) 拼音排序比较器（给 bundle 里 get_all_procedures_xml 的 sort 用）
  var collator = null;
  try { collator = new Intl.Collator('zh-CN-u-co-pinyin', { numeric: true, sensitivity: 'base' }); } catch (e) {}
  if (!collator) { try { collator = new Intl.Collator('zh-CN', { numeric: true }); } catch (e) {} }
  window.__k4pProcCmp = function (a, b) {
    var an = String((a && a.name) || '').toLowerCase();
    var bn = String((b && b.name) || '').toLowerCase();
    var r = collator ? collator.compare(an, bn) : (an < bn ? -1 : an > bn ? 1 : 0);
    if (r) return r;
    return ((a && a.created_timestamp) || 0) - ((b && b.created_timestamp) || 0);
  };

  // 2) 函数飞窗搜索栏
  var BAR_EXTRA = 46; // 搜索栏占的高度（CSS px），飞窗内容整体下移这么多
  var fl = null;
  var origShow = null;
  var origHide = null;
  var bar = null;
  var input = null;
  var clearBtn = null;
  var hint = null;
  var basePad = null; // 飞窗原始 padding_top
  var barOn = false;
  var inShow = false;
  var composing = false;
  var debTimer = 0;
  var rafId = 0;
  var lastPos = '';

  function el(tag, css) {
    var d = document.createElement(tag);
    if (css) d.style.cssText = css;
    return d;
  }

  function ensureBar() {
    if (bar) return;
    bar = el('div', 'position:fixed;z-index:10060;box-sizing:border-box;display:none;padding:6px 10px 0 10px;background:transparent;');
    bar.id = 'k4p-proc-bar';
    input = el('input', 'width:100%;height:32px;box-sizing:border-box;border-radius:8px;border:1px solid #d9dce3;background:#fff;color:#2b2f36;font:13px/30px system-ui,-apple-system,"Microsoft YaHei",sans-serif;padding:0 28px 0 10px;outline:none;box-shadow:0 1px 3px rgba(0,0,0,.08);');
    input.type = 'text';
    input.placeholder = '搜索函数名…';
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('spellcheck', 'false');
    clearBtn = el('span', 'position:absolute;right:16px;top:11px;width:22px;height:22px;line-height:20px;text-align:center;font:16px/20px Arial,sans-serif;color:#9aa0aa;cursor:pointer;display:none;user-select:none;');
    clearBtn.textContent = '×';
    hint = el('div', 'position:absolute;left:0;top:44px;width:100%;text-align:center;font:12px/20px system-ui,-apple-system,"Microsoft YaHei",sans-serif;color:#8a8f99;pointer-events:none;display:none;');
    hint.textContent = '没有匹配的函数';
    bar.appendChild(input);
    bar.appendChild(clearBtn);
    bar.appendChild(hint);
    (document.getElementById('content_blockly') || document.body).appendChild(bar);

    // 别让点击/拖动输入框被 Blockly 当成「点画布外」而关闭飞窗
    ['mousedown', 'pointerdown', 'touchstart', 'click', 'dblclick'].forEach(function (ev) {
      bar.addEventListener(ev, function (e) { e.stopPropagation(); });
    });
    input.addEventListener('compositionstart', function () { composing = true; });
    input.addEventListener('compositionend', function () { composing = false; schedule(); });
    input.addEventListener('input', function () { if (!composing) schedule(); });
    input.addEventListener('keydown', function (e) {
      e.stopPropagation();
      if (e.key === 'Escape') {
        e.preventDefault();
        if (input.value) { input.value = ''; schedule(true); } else input.blur();
      } else if (e.key === 'Enter') {
        e.preventDefault();
      }
    });
    input.addEventListener('keyup', function (e) { e.stopPropagation(); });
    input.addEventListener('keypress', function (e) { e.stopPropagation(); });
    clearBtn.addEventListener('mousedown', function (e) { e.preventDefault(); e.stopPropagation(); });
    clearBtn.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      if (input) { input.value = ''; schedule(true); input.focus(); }
    });
    window.addEventListener('resize', function () { if (barOn) positionBar(); });
  }

  function updateClear() {
    if (clearBtn && input) clearBtn.style.display = input.value ? 'block' : 'none';
  }

  function positionBar(force) {
    if (!fl || !fl.svg_group || !bar) return;
    var r = fl.svg_group.getBoundingClientRect();
    var key = r.left + ',' + r.top + ',' + r.width;
    if (!force && key === lastPos) return;
    lastPos = key;
    bar.style.left = r.left + 'px';
    bar.style.top = r.top + 'px';
    bar.style.width = r.width + 'px';
    bar.style.height = BAR_EXTRA + 'px';
  }

  // 飞窗打开时有一段滑入动画、工具箱也可能重排，逐帧跟住飞窗矩形位置
  function trackPos() {
    if (!barOn) { rafId = 0; return; }
    positionBar(false);
    rafId = requestAnimationFrame(trackPos);
  }

  function applyPad() {
    if (!fl) return;
    if (basePad == null) basePad = typeof fl.padding_top === 'number' ? fl.padding_top : 15;
    var want = basePad + BAR_EXTRA;
    if (fl.padding_top !== want) {
      fl.padding_top = want;
      try { fl.set_padding_top && fl.set_padding_top(want); } catch (e) {}
    }
    try { fl.scrollbar_ && fl.scrollbar_.resize && fl.scrollbar_.resize(); } catch (e) {}
  }

  function restorePad() {
    if (!fl || basePad == null) return;
    if (fl.padding_top !== basePad) {
      fl.padding_top = basePad;
      try { fl.set_padding_top && fl.set_padding_top(basePad); } catch (e) {}
    }
    try { fl.scrollbar_ && fl.scrollbar_.resize && fl.scrollbar_.resize(); } catch (e) {}
  }

  function showBar() {
    if (!bar) return;
    bar.style.display = 'block';
    barOn = true;
    updateClear();
    if (hint) hint.style.display = 'none';
    positionBar(true);
    if (!rafId) rafId = requestAnimationFrame(trackPos);
  }

  function hideBar() {
    if (bar) bar.style.display = 'none';
    if (hint) hint.style.display = 'none';
    barOn = false;
    lastPos = '';
    restorePad();
  }

  function resetQuery() {
    clearTimeout(debTimer);
    if (input) input.value = '';
    updateClear();
    if (hint) hint.style.display = 'none';
  }

  function procName(node) {
    try {
      var f = node.querySelector && node.querySelector('field[name="NAME"]');
      if (f && f.textContent) return f.textContent;
    } catch (e) {}
    return node.textContent || '';
  }

  // 从官方分类回调拿当前全部条目：prefix（图标/定义函数/返回/分隔线）+ 函数调用块（bundle 已按拼音排好）
  function buildList(q) {
    var ws = (fl && fl.targetWorkspace_) || (window.Blockly && window.Blockly.mainWorkspace);
    var cb = ws && ws.get_toolbox_category_callback && ws.get_toolbox_category_callback('PROCEDURE');
    if (!cb) return null;
    var arr = cb(ws) || [];
    q = String(q || '').replace(/^\s+|\s+$/g, '').toLowerCase();
    var prefix = [], calls = [], i;
    for (i = 0; i < arr.length; i++) {
      var node = arr[i];
      if (!node || !node.tagName) continue;
      var tag = String(node.tagName).toUpperCase();
      if (tag === 'BLOCK' && /^procedures_2_call(noreturn|return)$/.test(node.getAttribute('type') || '')) calls.push(node);
      else prefix.push(node);
    }
    if (!q) { R.filtered = calls.length; return prefix.concat(calls); }
    var hit = [];
    for (i = 0; i < calls.length; i++) {
      if (String(procName(calls[i])).toLowerCase().indexOf(q) >= 0) hit.push(calls[i]);
    }
    R.filtered = hit.length;
    return hit;
  }

  // 用当前关键字重画飞窗内容（直接调原 show(数组)，不经过包装）
  function applyQuery() {
    if (!fl || !barOn) return;
    var q = input ? input.value : '';
    var list = buildList(q);
    if (list === null) return;
    var keepFocus = document.activeElement === input;
    inShow = true;
    try { origShow.call(fl, list); } finally { inShow = false; }
    applyPad();
    try { fl.scroll_to_start && fl.scroll_to_start(); } catch (e) {}
    showBar();
    if (hint) hint.style.display = (String(q).replace(/^\s+|\s+$/g, '') && !list.length) ? 'block' : 'none';
    positionBar();
    if (keepFocus && input && document.activeElement !== input) { try { input.focus(); } catch (e) {} }
  }

  function schedule(immediate) {
    clearTimeout(debTimer);
    if (immediate) { applyQuery(); return; }
    debTimer = setTimeout(applyQuery, 100);
  }

  function hook(f) {
    if (!f || f.__k4pProcHook) return;
    if (fl && fl !== f && barOn) { try { hideBar(); } catch (e) {} }
    fl = f;
    f.__k4pProcHook = true;
    origShow = f.show;
    origHide = f.hide;
    f.show = function (cat) {
      if (typeof cat === 'string') {
        if (cat === 'PROCEDURE') {
          R.shows++;
          resetQuery();
          var list = buildList('');
          if (list === null) { hideBar(); return origShow.call(this, cat); }
          inShow = true;
          try { origShow.call(this, list); } finally { inShow = false; }
          ensureBar();
          applyPad();
          showBar();
          return;
        }
        if (barOn) hideBar();
        resetQuery();
        return origShow.call(this, cat);
      }
      // 其它分类（普通分类传进来的是 XML 数组，不是分类名）：收掉搜索栏、还原 padding
      if (barOn) hideBar();
      resetQuery();
      inShow = true;
      try { return origShow.call(this, cat); } finally { inShow = false; }
    };
    f.hide = function () {
      if (!inShow && barOn) { hideBar(); resetQuery(); }
      return origHide.apply(this, arguments);
    };
  }

  function tryHook() {
    try {
      var B = window.Blockly, ws = B && B.mainWorkspace;
      if (!ws) return;
      var tb = ws.get_toolbox && ws.get_toolbox();
      var f = tb && tb.flyout;
      if (f && !f.__k4pProcHook && typeof f.show === 'function' && typeof f.hide === 'function') hook(f);
    } catch (e) {
      R.err = String((e && e.message) || e).slice(0, 140);
    }
  }

  ensureBar();
  tryHook();
  setInterval(tryHook, 400);
  console.log('[k4p] proc 已装载');
})();
