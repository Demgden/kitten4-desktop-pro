/* k4p-search：全局积木搜索（工具栏那个搜索 / Ctrl+F）用过一次之后的编辑卡顿修复
 *
 * 症状：搜索结果出来之后，哪怕不再碰搜索框，只是像平时一样改积木值 / 拖积木，帧率就掉一截，
 *       积木越多越明显（5513 块时每改一次值多一次 ~100ms 的整库序列化；拖完积木还会卡好几秒）。
 *
 * 官方代码（bundle 里的 candidate_blocks_manager / 搜索组件的 change 监听）：
 *   1) update_blocks(ids)：每次积木变化都调用 Blockly.json.workspace_to_json(整个工作区)，
 *      只为了拿被改那几块的数据；改一次值就整库序列化一遍。
 *   2) end_drag：每次拖完积木，把工作区【全部】块的 id 当 CHANGE 刷新 → 整库序列化 + 每块重建积木抽文字。
 *   3) remove_highlight_of_panel_and_workspace()：每次点击/拖动/改值都无条件 forceUpdate 搜索组件
 *      （结果列表 DOM 很大），哪怕根本没选中过搜索结果。
 *   4) remove_blocks(ids)：每删一块都 lodash omit 克隆整份 5000+ 键的索引表。
 *
 * 本文件只提供一个函数 window.__k4pSearchJson(ids)：给这几个 id 生成「搜索文字提取真正会用到的最小
 * workspace JSON」——每块自己那层（仍由官方 block_to_json 生成，字段/约束/影子一致）+ 它的影子子块，
 * 非影子子块只放一个 { is_shadow:false } 占位（官方 get_block_text 只读这一下）。
 * 另在 bundle 里改了若干处（tools/patch_editor.js 的 srch 步骤），并补全搜索范围：
 *   - 函数调用块按被调函数名入索引（显示在参数占位 […] 前面）；
 *   - 块注释全文入索引，显示段染成 #3882FF（渲染前由 __k4pSearchMark 拆标记）。
 *
 * 不改积木对象、不改连接、不改结果格式；出错就退回官方 workspace_to_json(整库)。
 * 关掉：?k4p_srch=0 或 localStorage.k4p_srch='0'
 */
(function () {
  'use strict';
  if (window.__k4pSearchJson) return;

  var R = (window.__k4pSearch = {
    on: true, calls: 0, blocks: 0, fallback: 0, err: '',
    textCalls: 0, fnRefs: 0, commentHits: 0,
  });
  R.snapshot = function () {
    return {
      on: R.on, calls: R.calls, blocks: R.blocks, fallback: R.fallback, err: R.err,
      textCalls: R.textCalls, fnRefs: R.fnRefs, commentHits: R.commentHits,
    };
  };
  try {
    if (/[?&]k4p_srch=0/.test(String(location.search || ''))) R.on = false;
    if (localStorage.getItem('k4p_srch') === '0') R.on = false;
  } catch (e) {}

  var empty = function () { return { blocks: {}, connections: {}, comments: {} }; };
  var stub = null;

  // 与 perf.js 同一招：借一个 stub 让官方 block_to_json 只吐「自己这一层 + 连接表」
  function self_layer(J, b) {
    if (!stub) {
      stub = Object.create(J);
      stub.block_to_json = empty;
      stub.merge_workspace_data = function () {};
    }
    return J.block_to_json.call(stub, b);
  }

  function stub_entry(out, id, isShadow) {
    var have = out.blocks[id];
    if (!have || have.__k4pStub) out.blocks[id] = { is_shadow: !!isShadow, __k4pStub: true };
  }

  // 跟随官方 Mo.a（block_text_extractor）.get_block_text 的读取路径：
  //   根块要 blocks[id] + connections[id]；输入连接上的子块：
  //     影子块 → 递归要完整一层（它也可能带影子子块）
  //     非影子块 → 官方只读 b.is_shadow，给占位条目即可
  function add_node(J, ws, out, b, depth, guard) {
    var have = out.blocks[b.id];
    if (have && !have.__k4pStub) return;
    if (depth > 64 || ++guard.n > 4000) return;
    var one = self_layer(J, b);
    var entry = one.blocks[b.id];
    if (!entry) return;
    out.blocks[b.id] = entry;
    var cons = one.connections[b.id] || {};
    out.connections[b.id] = cons;
    for (var cid in one.comments) out.comments[cid] = one.comments[cid];
    for (var id in cons) {
      var c = cons[id];
      if (!c || c.type !== 'input') continue;
      var cb = ws.get_block_by_id(id);
      if (!cb) continue;
      if (cb.is_shadow && cb.is_shadow()) add_node(J, ws, out, cb, depth + 1, guard);
      else stub_entry(out, id, false);
    }
  }

  window.__k4pSearchJson = function (ids) {
    var B = window.Blockly, J = B && B.json, ws = B && B.mainWorkspace;
    if (!J || !ws) return { blocks: {}, connections: {}, comments: {} };
    if (!R.on || !ids) return J.workspace_to_json(ws);
    R.calls++;
    try {
      var out = { blocks: {}, connections: {}, comments: {} };
      var guard = { n: 0 }, i, n = 0;
      for (i = 0; i < ids.length; i++) {
        var id = ids[i], b = ws.get_block_by_id(id);
        if (!b) { stub_entry(out, id, true); continue; }
        if (b.is_shadow && b.is_shadow()) { stub_entry(out, id, true); continue; }
        add_node(J, ws, out, b, 0, guard);
        n++;
      }
      R.blocks = n;
      return out;
    } catch (e) {
      R.fallback++;
      R.err = String((e && e.message) || e).slice(0, 140);
      return J.workspace_to_json(ws);
    }
  };

  /* ---- 搜索范围补全：函数调用块索引「被调用的函数名」，以及块注释的文字 ----
   * 官方 get_block_text 只看从 JSON 重建出来的临时块的 fieldRow：
   *   - 函数调用块（procedures_2_callnoreturn / procedures_2_callreturn）显示函数名的
   *     NAME 字段是 FieldLabelSerializable，名字来自 mutation，临时块上 label 是空串
   *     → 调用块索引文字为空，搜函数名只能搜到定义头（procedures_2_defnoreturn）。
   *   - 块注释不参与字段提取（JSON 里块只存 comment: 注释 id，文字在同份 JSON 的
   *     comments[id].text）→ 注释里的字完全搜不到。
   * 官方 assemble_text 在 get_block_text 之后调用这里，往两份文字数组追加：
   *   - 调用块：函数名进显示文字和匹配文字（显示成 [函数名]）。
   *   - 块注释：全文进匹配文字；显示文字里加「[注释：前 30 字…]」方便辨认。
   * 只读 JSON，不碰积木。关掉 srch（?k4p_srch=0）时 bundle 里那段不调用本函数仍生效，
   * 所以搜索范围补全不受 k4p_srch 开关影响。
   */
  var CALL_TYPES = { procedures_2_callnoreturn: 1, procedures_2_callreturn: 1 };
  var COMMENT_DISPLAY_MAX = 30;
  var CMT_OPEN = '\uE000', CMT_CLOSE = '\uE001';
  R.COMMENT_COLOR = '#3882FF';

  // 搜索结果渲染前把带标记的 token 拆开：注释段标 comment:true（渲染器给它上 #3882FF）。
  // input: [{value, highlight}]（官方 render_text_with_highlight 的关键词切分结果）。
  window.__k4pSearchMark = function (tokens) {
    if (!tokens || !tokens.length) return tokens;
    var i, has = false;
    for (i = 0; i < tokens.length; i++) {
      var tv = String(tokens[i].value || '');
      if (tv.indexOf(CMT_OPEN) >= 0 || tv.indexOf(CMT_CLOSE) >= 0) { has = true; break; }
    }
    if (!has) return tokens;
    var out = [], inC = false;
    for (i = 0; i < tokens.length; i++) {
      var tok = tokens[i], v = String(tok.value || '');
      if (v.indexOf(CMT_OPEN) < 0 && v.indexOf(CMT_CLOSE) < 0) {
        out.push(inC ? { value: v, highlight: tok.highlight, comment: true } : tok);
        continue;
      }
      var last = 0, k, ch;
      for (k = 0; k < v.length; k++) {
        ch = v.charAt(k);
        if (ch !== CMT_OPEN && ch !== CMT_CLOSE) continue;
        if (k > last) {
          var seg = v.slice(last, k);
          out.push(inC ? { value: seg, highlight: tok.highlight, comment: true } : { value: seg, highlight: tok.highlight });
        }
        inC = ch === CMT_OPEN;
        last = k + 1;
      }
      if (last < v.length) {
        var tail = v.slice(last);
        out.push(inC ? { value: tail, highlight: tok.highlight, comment: true } : { value: tail, highlight: tok.highlight });
      }
    }
    return out;
  };

  function xml_unescape(s) {
    return String(s)
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
      .replace(/&#(\d+);/g, function (m, n) { return String.fromCharCode(Number(n)); })
      .replace(/&#x([0-9a-f]+);/gi, function (m, n) { return String.fromCharCode(parseInt(n, 16)); })
      .replace(/&amp;/g, '&');
  }

  function call_name(bj) {
    var f = bj.fields && bj.fields.NAME;
    if (typeof f === 'string' && f.replace(/\s+/g, '')) return f;
    var m = typeof bj.mutation === 'string' && /(?:^|\s)name="([^"]*)"/.exec(bj.mutation);
    if (m && m[1]) return xml_unescape(m[1]);
    return '';
  }

  function comment_text(bj, wsJson) {
    var c = bj.comment;
    if (!c) return '';
    if (typeof c === 'string') {
      var e = wsJson && wsJson.comments && wsJson.comments[c];
      if (!e) return '';
      return typeof e === 'string' ? e : (typeof e.text === 'string' ? e.text : '');
    }
    if (typeof c === 'object' && typeof c.text === 'string') return c.text;
    return '';
  }

  window.__k4pSearchText = function (bj, wsJson, r) {
    if (!bj || !r) return;
    R.textCalls++;
    try {
      var d = r.field_texts_to_be_displayed, m = r.field_texts_text_to_be_matched;
      if (!d || !m) return;
      if (CALL_TYPES[bj.type] === 1) {
        var name = call_name(bj);
        if (name && d.join('').indexOf(name) === -1) {
          // 函数名放最前（参数占位 […] 在名称后面），与积木在画布上的阅读顺序一致
          d.unshift(name);
          m.unshift(name);
          R.fnRefs++;
        }
      }
      var ct = comment_text(bj, wsJson);
      if (ct) {
        var clean = String(ct).replace(/\s+/g, ' ').trim();
        if (clean) {
          var shown = clean.length > COMMENT_DISPLAY_MAX ? clean.slice(0, COMMENT_DISPLAY_MAX) + '…' : clean;
          // 注释段用私用区字符包住（C0/C1），搜索结果渲染时整段染成 #3882FF（__k4pSearchMark 拆回）
          d.push(CMT_OPEN + '[注释：' + shown + ']' + CMT_CLOSE);
          m.push(ct);
          R.commentHits++;
        }
      }
    } catch (e) {
      R.err = ('text:' + String((e && e.message) || e)).slice(0, 140);
    }
  };
  console.log('[k4p] search 已装载');
})();
