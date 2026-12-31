'use strict';
/**
 * 预载 / 打开作品加速：开关与计数（配合 patch_editor.js 的 load 步骤）。
 *
 * 这次改的是「把 block_data_json 读进工作区」这条链路（json_to_workspace），不碰保存格式：
 *   1. measure_text 不再把测量用的 canvas 挂到 document.body：
 *      挂着的 canvas 在加载期每次 canvas.font / measureText 都会同步排版整棵脏 SVG，
 *      实测 506 次测量 1.29s → 0.10s（渲染阶段 4.5s → 3.4s）。
 *   2. respawn_shadow 先判 is_connected() 再取 get_shadow_dom()：
 *      影子块在 JSON 里本来就连着，原来仍会对每条连接解析一遍影子 XML（550ms 白花）。
 *   3. string_to_dom 复用同一个 DOMParser（原来每个 XML 都 new 一个）。
 *   4. tokenize_interpolation（消息分词）按字符串缓存，同一个积木类型的 message 只分一次。
 *   5. json_to_workspace 期间缓存变量/列表下拉（get_variables_dropdown）的结果：
 *      7261 块里有几千个变量/列表下拉积木，每次字段初始化都重建一遍全部变量（约 1.5s）。
 *      只在读入工作区期间生效（结束后立刻清空），平时编辑仍实时取最新变量。
 *
 * 关掉：?k4p_load=0 或 localStorage.k4p_load='0' 后重启（bundle 里每处都有判断，回到原版行为）。
 * 状态：window.__k4pLoad.snapshot() → {on, vdHits, vdMiss, vdSize, tokSize}
 */
(function () {
  var q = '';
  try { q = String((window.location && window.location.search) || ''); } catch (_) {}
  var off = /[?&]k4p_load=0(&|$)/.test(q);
  if (!off) { try { off = window.localStorage && localStorage.getItem('k4p_load') === '0'; } catch (_) {} }
  var on = !off;
  // [0]=下拉缓存命中, [1]=未命中, [2]=上一次工作区读入结束时缓存条目数
  var stat = window.__k4pVdStat = [0, 0, 0];
  window.__k4pLoadOn = on;
  window.__k4pLoad = {
    on: on,
    snapshot: function () {
      var u = window.Blockly && window.Blockly.mainWorkspace && window.Blockly.mainWorkspace.utils;
      return {
        on: on,
        vdHits: stat[0],
        vdMiss: stat[1],
        vdSize: stat[2],
        tokSize: u && u.__k4pTok ? u.__k4pTok.size : 0,
      };
    },
  };
})();
