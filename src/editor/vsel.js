/* k4p-vsel：变量/列表下拉选择面板加搜索框
 *
 * 场景：点「变量 / 列表」积木上的下拉字段（选择变量 / 选择列表），官方弹出的是一个
 *       很长的选项面板，变量或列表一多只能一行行翻。本脚本在这个面板里加搜索：
 *   - 只在变量/列表选择面板生效（选项带 __add_variable / __add_list 标记，由 bundle 的
 *     show_editor 在 show_widget 前调用 window.__k4pVselMark(options, field, block) 告知）；
 *   - 默认排序和全部选项不变（只做隐藏/显示过滤，不改顺序）；搜索按名称「包含」匹配，
 *     不区分大小写；「新建变量/新建列表」和分隔线在输入关键字时暂时隐藏；
 *   - 搜索栏贴近积木：面板向上展开（菜单 style.bottom 有值）时放在面板最下方，
 *     向下展开（style.top 有值）时放在面板最上方；
 *   - 面板一打开自动聚焦搜索框，直接打字即可过滤；Enter 直接把第一个匹配项设为当前值；
 *     Esc：有字先清空，没字关闭面板；支持中文输入法组合输入；鼠标点选照常工作；
 *   - 无匹配时在面板里显示「没有匹配的变量 / 列表」。
 *
 * 配合 tools/patch_editor.js 的 vsel 步骤使用（bundle 只有 1 处标记调用；面板本身的
 * DOM 操作都在这里，React 重渲染时脚本会自己检测并补回搜索栏）。
 * 关掉：地址栏加 ?k4p_vsel=0，或 localStorage.k4p_vsel='0' 后重启。
 * 状态：window.__k4pVsel.snapshot() → {on, opens, filtered, picks, err}
 */
(function () {
  'use strict';
  if (window.__k4pVsel) return;

  var R = (window.__k4pVsel = { on: true, opens: 0, filtered: 0, picks: 0, err: '' });
  R.snapshot = function () {
    return { on: R.on, opens: R.opens, filtered: R.filtered, picks: R.picks, err: R.err };
  };
  try {
    if (/[?&]k4p_vsel=0/.test(String(location.search || ''))) R.on = false;
    if (localStorage.getItem('k4p_vsel') === '0') R.on = false;
  } catch (e) {}
  if (!R.on) return;

  var pending = null; // { kind: 'variable' | 'list', at: 时间戳 }
  var active = null; // 当前已加搜索栏的面板
  var observer = null;
  var ensureTimer = 0;

  // 变量/列表选择面板的选项数组开头会带 __add_variable / __add_list（「新建」项）
  function kind_of_options(opts) {
    if (!opts || typeof opts.length !== 'number') return '';
    for (var i = 0; i < opts.length; i++) {
      var o = opts[i];
      if (!o) continue;
      var v = Array.isArray(o) ? o[1] : o.value;
      if (v === '__add_variable') return 'variable';
      if (v === '__add_list') return 'list';
    }
    return '';
  }

  window.__k4pVselMark = function (opts, field, block) {
    try {
      var k = kind_of_options(opts);
      pending = k ? { kind: k, at: Date.now() } : null;
      if (pending) schedule();
    } catch (e) {
      R.err = String((e && e.message) || e).slice(0, 140);
    }
  };

  function schedule() {
    if (ensureTimer) return;
    ensureTimer = setTimeout(function () {
      ensureTimer = 0;
      run_ensure();
    }, 0);
  }

  function find_menu() {
    var root = document.getElementById('kitten_widget');
    if (!root) return null;
    // 菜单最外层：class 带 menu_wrap 的固定定位容器
    return root.querySelector('[class*="menu_wrap"]') || null;
  }

  function run_ensure() {
    if (!R.on) return;
    var menu = find_menu();
    if (!menu) {
      if (active) teardown();
      return;
    }
    if (active && active.menu === menu) {
      if (active.bar && active.bar.parentNode === menu) return; // 已就绪
      // React 重渲染把搜索栏/列表项换掉了：按原类型与原关键字重建
      var keepKind = active.kind;
      var keepQuery = active.input ? active.input.value : '';
      teardown();
      attach(menu, keepKind);
      if (active && keepQuery) {
        active.input.value = keepQuery;
        filter(active);
      }
      return;
    }
    if (active) teardown();
    if (!pending) return;
    if (Date.now() - pending.at > 3000) {
      pending = null;
      return;
    }
    var kind = pending.kind;
    // 变量/列表下拉走普通菜单（normal_menu_wrap），没有普通菜单就等下一轮
    if (!menu.querySelector('[class*="normal_menu_wrap"]')) return;
    pending = null;
    try {
      attach(menu, kind);
    } catch (e) {
      R.err = String((e && e.message) || e).slice(0, 140);
    }
  }

  function attach(menu, kind) {
    var normal = menu.querySelector('[class*="normal_menu_wrap"]');
    if (!normal) return;

    // React 在 style 里写了 top 或 bottom：有 bottom 说明面板向上展开（底边贴积木）
    var upward = !!menu.style.bottom;

    var bar = document.createElement('div');
    bar.id = 'k4p-vsel-bar';
    bar.className = 'k4p-vsel-bar';
    bar.style.cssText =
      'box-sizing:border-box;width:100%;min-width:176px;padding:4px 8px;background:#fff;' +
      (upward
        ? 'border-top:1px solid #eceef2;padding-top:5px;'
        : 'border-bottom:1px solid #eceef2;padding-bottom:5px;');

    var input = document.createElement('input');
    input.className = 'k4p-vsel-input';
    input.type = 'text';
    input.placeholder = kind === 'list' ? '搜索列表…' : '搜索变量…';
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('spellcheck', 'false');
    input.style.cssText =
      'width:100%;height:28px;box-sizing:border-box;border-radius:6px;border:1px solid #d9dce3;' +
      'background:#fff;color:#2b2f36;font:13px/26px system-ui,-apple-system,"Microsoft YaHei",sans-serif;' +
      'padding:0 8px;outline:none;';
    bar.appendChild(input);

    if (upward) menu.appendChild(bar);
    else menu.insertBefore(bar, menu.firstChild);

    var oldMaxH = normal.style.maxHeight;
    try {
      // 给搜索栏让出高度（原来 max-height 是 calc(50vh - 20px)）
      normal.style.maxHeight = 'calc(50vh - 64px)';
    } catch (e) {}

    var a = {
      menu: menu,
      normal: normal,
      bar: bar,
      input: input,
      kind: kind,
      upward: upward,
      query: '',
      composing: false,
      items: [],
      hint: null,
      oldMaxH: oldMaxH,
    };

    // 收集原始菜单项（保持 DOM/数据原顺序）
    var kids = Array.prototype.slice.call(normal.children);
    for (var i = 0; i < kids.length; i++) {
      var el = kids[i];
      if (!el || el.nodeType !== 1) continue;
      var cls = String(el.className || '');
      var k = '';
      if (
        cls.indexOf('text_menu_item') !== -1 ||
        cls.indexOf('img_menu_item') !== -1 ||
        cls.indexOf('sub_menu_item') !== -1
      )
        k = 'opt';
      else if (cls.indexOf('add_menu_item') !== -1) k = 'add';
      else if (cls.indexOf('divider') !== -1) k = 'divider';
      if (!k) continue;
      var txt = String(el.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
      a.items.push({ el: el, kind: k, text: txt });
    }

    var hint = document.createElement('div');
    hint.className = 'k4p-vsel-empty';
    hint.style.cssText =
      'display:none;box-sizing:border-box;padding:10px 16px;color:#8a8f99;' +
      'font:13px/20px system-ui,-apple-system,"Microsoft YaHei",sans-serif;white-space:nowrap;';
    hint.textContent = kind === 'list' ? '没有匹配的列表' : '没有匹配的变量';
    normal.appendChild(hint);
    a.hint = hint;

    // 别让点击/输入让 React 的 menu_wrap onClick 把面板关掉
    ['mousedown', 'pointerdown', 'mouseup', 'click', 'dblclick', 'touchstart'].forEach(function (ev) {
      bar.addEventListener(ev, function (e) {
        e.stopPropagation();
      });
    });

    input.addEventListener('compositionstart', function () {
      a.composing = true;
    });
    input.addEventListener('compositionend', function () {
      a.composing = false;
      filter(a);
    });
    input.addEventListener('input', function () {
      if (!a.composing) filter(a);
    });
    input.addEventListener('keydown', function (e) {
      e.stopPropagation();
      if (e.isComposing || a.composing || e.keyCode === 229) return;
      if (e.key === 'Enter' || e.keyCode === 13) {
        e.preventDefault();
        pick_first(a);
      } else if (e.key === 'Escape' || e.keyCode === 27) {
        e.preventDefault();
        if (input.value) {
          input.value = '';
          filter(a);
        } else {
          try {
            input.blur();
          } catch (err) {}
        }
      }
    });
    ['keypress', 'keyup'].forEach(function (ev) {
      input.addEventListener(ev, function (e) {
        e.stopPropagation();
      });
    });

    active = a;
    R.opens++;
    filter(a);
    try {
      input.focus();
    } catch (e) {}
    // 面板刚挂载时组件还会 focus 一下 menu_wrap / 初始化滚动条，下一拍再确保焦点在搜索框
    setTimeout(function () {
      if (active !== a) return;
      if (document.activeElement !== input) {
        try {
          input.focus();
        } catch (e) {}
      }
    }, 0);
  }

  function filter(a) {
    var q = String(a.input.value || '').trim().toLowerCase();
    a.query = q;
    var shown = 0;
    for (var i = 0; i < a.items.length; i++) {
      var it = a.items[i];
      if (it.kind === 'opt') {
        var ok = !q || it.text.indexOf(q) !== -1;
        it.el.style.display = ok ? '' : 'none';
        if (ok) shown++;
      } else {
        it.el.style.display = q ? 'none' : '';
      }
    }
    if (a.hint) a.hint.style.display = q && shown === 0 ? 'block' : 'none';
    if (q) R.filtered++;
    try {
      a.normal.scrollTop = 0;
    } catch (e) {}
  }

  function pick_first(a) {
    if (!a || !a.query) return;
    for (var i = 0; i < a.items.length; i++) {
      var it = a.items[i];
      if (it.kind === 'opt' && it.el.style.display !== 'none') {
        R.picks++;
        try {
          it.el.click();
        } catch (e) {
          R.err = String((e && e.message) || e).slice(0, 140);
        }
        return;
      }
    }
  }

  function teardown() {
    var a = active;
    active = null;
    if (!a) return;
    try {
      if (a.bar && a.bar.parentNode) a.bar.parentNode.removeChild(a.bar);
      if (a.hint && a.hint.parentNode) a.hint.parentNode.removeChild(a.hint);
      if (a.normal) {
        a.normal.style.maxHeight = a.oldMaxH || '';
        for (var i = 0; i < a.items.length; i++) a.items[i].el.style.display = '';
      }
    } catch (e) {
      R.err = String((e && e.message) || e).slice(0, 140);
    }
  }

  // React 的 onBlur 实际挂在原生 blur（capture）上：焦点在面板内部移动（menu↔搜索框/菜单项）时
  // 必须在 window capture 阶段先拦住 blur / focusout，否则组件会先 hide/卸载。
  // 焦点真正离开面板（relatedTarget 为 null 或面板外）时不拦，让原 onBlur 正常隐藏。
  try {
    window.addEventListener(
      'blur',
      function (e) {
        if (!active) return;
        var rt = e.relatedTarget;
        if (rt && active.menu && active.menu.contains(rt)) {
          e.stopPropagation();
          if (e.stopImmediatePropagation) e.stopImmediatePropagation();
        }
      },
      true
    );
    window.addEventListener(
      'focusout',
      function (e) {
        if (!active) return;
        var rt = e.relatedTarget;
        if (rt && active.menu && active.menu.contains(rt)) e.stopPropagation();
      },
      true
    );
  } catch (e) {}

  function start_observer() {
    if (observer || typeof MutationObserver !== 'function') return;
    try {
      observer = new MutationObserver(function () {
        if (!pending && !active) return;
        run_ensure();
      });
      observer.observe(document.body || document.documentElement, { childList: true, subtree: true });
    } catch (e) {
      R.err = String((e && e.message) || e).slice(0, 140);
    }
  }

  start_observer();
  schedule();
  console.log('[k4p] vsel 已装载');
})();
