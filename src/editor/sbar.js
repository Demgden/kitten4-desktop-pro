/* k4p-sbar：扩展积木区右侧 / 底部滚动条的抓取命中范围
 *
 * 原版滚动条（Blockly 的 svg.blocklyScrollbarVertical / Horizontal）只有 15px 宽，
 * 而且右侧那条距窗口右边缘还留了约 10px 空白，滑块本身更是只有 6px 宽 ——
 * 全屏时把鼠标贴到屏幕右边缘反而点不到滚动条，很难抓。
 *
 * 这里不改滚动条外观和滚动逻辑，只在 document 的 capture 阶段多认一块「透明热区」：
 *   - 右侧垂直条：从条左缘再向左扩 LEFT 像素，向右一直衔接到窗口右边缘；
 *   - 底部水平条：从条上缘再向上扩 UP 像素，向下一直衔接到窗口下边缘；
 * 在热区里按下左键直接调用原滚动条的「拖动滑块」处理（on_mousedown_handle），
 * 于是贴着屏幕边缘也能一下子抓住并拖动；滚动条自身的点击翻页、外观、坐标全不变。
 *
 * 配合 tools/patch_editor.js 的 sbar 步骤使用（只注入本脚本，不改 bundle）。
 * 关掉：地址栏加 ?k4p_sbar=0，或 localStorage.k4p_sbar='0' 后重启。
 * 状态：window.__k4pSbar.snapshot() → {on, hits, left, up, err}
 */
(function () {
  'use strict';
  if (window.__k4pSbar) return;

  var R = (window.__k4pSbar = {
    on: true,
    hits: 0,
    left: 28, // 垂直条向左额外命中（像素）
    up: 24,   // 水平条向上额外命中（像素）
    err: '',
  });
  R.snapshot = function () {
    return { on: R.on, hits: R.hits, left: R.left, up: R.up, err: R.err };
  };
  try {
    if (/[?&]k4p_sbar=0/.test(String(location.search || ''))) R.on = false;
    if (localStorage.getItem('k4p_sbar') === '0') R.on = false;
  } catch (e) {}
  if (!R.on) return;

  function pair() {
    var B = window.Blockly;
    var w = B && B.mainWorkspace;
    return w && w.get_scrollbar ? w.get_scrollbar() : null;
  }

  function usable(bar) {
    if (!bar || !bar.outer_svg_ || !bar.on_mousedown_handle) return false;
    if (bar.outer_svg_.getAttribute('display') === 'none') return false;
    return true;
  }

  // 热区可能压到悬浮的按钮 / 输入框 / 下拉菜单，这些交给它们自己处理
  function skip_target(el) {
    if (!el || !el.closest) return false;
    if (el.closest('button,input,textarea,select,a,[contenteditable="true"],[role="button"]')) return true;
    if (el.closest('[class*="btn"],[class*="zoom"],[class*="menu_wrap"]')) return true;
    var widget = document.getElementById('kitten_widget');
    return !!(widget && widget.contains(el));
  }

  document.addEventListener(
    'mousedown',
    function (e) {
      if (!R.on || (e.button && e.button !== 0)) return;
      var el = e.target;
      var x = e.clientX, y = e.clientY;
      var winR = window.innerWidth || document.documentElement.clientWidth;
      var winB = window.innerHeight || document.documentElement.clientHeight;
      // 滚动条原生滑块/轨道一般由官方监听处理（保留单击轨道翻页）；
      // 例外：贴着屏幕最外沿（右/下最后 10px）的那段轨道也改成直接抓拖动
      if (el && el.closest && el.closest('.blocklyScrollbarVertical,.blocklyScrollbarHorizontal')) {
        var cls = String((el.getAttribute && el.getAttribute('class')) || '');
        var atScreenEdge = x >= winR - 10 || y >= winB - 10;
        if (!(cls.indexOf('blocklyScrollbarBackground') !== -1 && atScreenEdge)) return;
      }
      if (skip_target(el)) return;

      var p = pair();
      if (!p) return;
      var v = p.v_scroll, h = p.h_scroll;
      var vRect = usable(v) ? v.outer_svg_.getBoundingClientRect() : null;
      var hRect = usable(h) ? h.outer_svg_.getBoundingClientRect() : null;

      try {
        // 右侧垂直条：向左扩 R.left，向右衔接到窗口右边缘。
        // 若整页缩放后原条左缘已被推到屏幕外，就按「条宽贴屏幕右缘」来算起点，保证屏内仍有可抓宽度。
        var vLeft = Math.min(vRect ? vRect.left : winR, winR - (vRect ? vRect.width : 0));
        if (vRect && vRect.width > 0 && vRect.height > 0 &&
            x >= vLeft - R.left && x <= Math.max(winR, vRect.right) &&
            y >= vRect.top && y <= vRect.bottom) {
          R.hits++;
          // capture 阶段绕过了官方绑在 target 上的 mousedown 检查，这里补记 touch/mouse 标识，
          // 否则随后绑定在 document 上的 mousemove 监听会把第一次拖动忽略掉
          if (v.touch_manager && v.touch_manager.check_touch_identifier) v.touch_manager.check_touch_identifier(e);
          v.on_mousedown_handle.call(v, e);
          e.stopPropagation();
          if (e.stopImmediatePropagation) e.stopImmediatePropagation();
          e.preventDefault();
          return;
        }
        // 底部水平条：向上扩 R.up，向下衔接到窗口下边缘
        var hTop = Math.min(hRect ? hRect.top : winB, winB - (hRect ? hRect.height : 0));
        if (hRect && hRect.width > 0 && hRect.height > 0 &&
            x >= hRect.left && x <= hRect.right &&
            y >= hTop - R.up && y <= Math.max(winB, hRect.bottom)) {
          R.hits++;
          if (h.touch_manager && h.touch_manager.check_touch_identifier) h.touch_manager.check_touch_identifier(e);
          h.on_mousedown_handle.call(h, e);
          e.stopPropagation();
          if (e.stopImmediatePropagation) e.stopImmediatePropagation();
          e.preventDefault();
        }
      } catch (err) {
        R.err = String((err && err.message) || err).slice(0, 140);
      }
    },
    true
  );

  console.log('[k4p] sbar 已装载');
})();
