'use strict';
/**
 * 给「Kitten4 桌面编辑器」打性能补丁（可重复执行，幂等）。
 *
 * 用法：
 *   node tools/patch_editor.js                # 默认改 dist/Kitten4编辑器
 *   node tools/patch_editor.js --target=路径   # 改指定目录（必须是含 resources/app 的安装目录）
 *   node tools/patch_editor.js --check         # 只检查，不改
 *   node tools/patch_editor.js --restore       # 用 .k4p.bak 还原
 *
 * 打的东西：
 *   1. bundle：get_descendants 由「递归 + 每层数组拷贝」改成显式栈迭代
 *      （一条 5000 块的链原本是 1250 万次 push，实测是打开作品时 7.9s 卡顿的主因之一）
 *   2. bundle：切换工作区不再「超 1000 块就等 200ms 再加载」
 *      —— 这段延迟让加载和编辑抢同一个工作区，异常还被 console.log 吞掉；
 *      改为等一帧（0ms）让加载提示画出来，失败时重试一次并把错误打到 console.error
 *   3. index.html：注入 k4p-perf.js（workspace_to_json 单遍序列化）、k4p-cull.js（积木视口裁剪）、
 *      k4p-quiet.js（隐藏控件不渲染 —— 隐藏的页面按钮里有 45 个 <g> 每帧写 matrix）
 *   4. main/index.js：禁用后台节流、开 GPU 光栅（「开始」预览同受益）
 *      注意别加 --js-flags=--max-old-space-size=4096：这个 Electron 版本加了会直接卡死页面
 *   5. bundle：平移从 SVG transform 属性挪到 CSS transform（attribute 只留 scale）
 *      —— 属性一变整个 SVG 子树 layout 脏，cull 每帧读 CTM 就把它 flush 出来，拖视角 240ms/帧
 *   6. index.html：注入 k4p-cloudswap.js（「保存」旁加「以本地作品替换」，用本地 .bcm4 覆盖当前云端作品内容，
 *      work_id 不变 —— 走官方 project_load/load_bcm_json 的 retain_bcm_info，不碰保存链路）
 *   7. bundle：浮层拖拽排序的 getRect 不再除 devicePixelRatio
 *      —— Windows 上那个「isInForeignObject」判的其实是 isWindows，于是绿线预览和落点
 *      整体缩到 1/DPR；只有页面缩放 80%（DPR 正好 1.0）时才准
 *   9. bundle + index.html：全局积木搜索的索引更新改增量（k4p-search.js，srch 步骤）
 *      —— 搜过一次后，每次改积木不再整库 workspace_to_json、拖拽结束不再重算全部块、
 *      没选中搜索结果时点击不再 forceUpdate 搜索面板、删块不再整表克隆索引
 *   10. bundle + index.html：自定义积木（函数）积木栏按拼音排序 + 顶部搜索栏（k4p-proc.js，proc 步骤）
 *      —— get_all_procedures_xml 的排序比较器改调 __k4pProcCmp（Chromium 内置 ICU 拼音 Collator）；
 *      飞窗 show/hide 包一层：打开函数分类时顶部盖一个输入框凑高 padding_top，按函数名包含过滤
 *      （只显示匹配的调用块；空关键字时显示原完整列表），离开/关闭/拖走时收掉并还原
 *   11. bundle + index.html：变量/列表积木的变量/列表选择面板加搜索栏（k4p-vsel.js，vsel 步骤）
 *   12. index.html：扩展积木区右侧/底部滚动条的抓取热区到屏幕边缘（k4p-sbar.js，sbar 步骤）
 *   13. bundle + index.html：读入工作区（预载）加速（k4p-load.js，load 步骤）——
 *      读入期间缓存变量/列表下拉结果、已连接的影子块不再解析影子 XML、DOMParser 复用、
 *      消息分词缓存、测量文字用的 canvas 不挂 body；每处都可由 ?k4p_load=0 关闭
 *      —— bundle 的 show_editor 调 show_widget 前通知 __k4pVselMark（按选项里的 __add_variable/__add_list 标记
 *      认出变量/列表下拉）；脚本在面板贴近积木的一侧插入搜索框（向上展开→底部，向下展开→顶部），
 *      打开即聚焦，按名称包含过滤（原顺序不变），Enter 选第一匹配；「新建变量/列表」在搜索时隐藏
 *   8. bundle + main：从播放器副本同步「运行时性能补丁」（播放器 tools/patch_rt.js / patch_num.js /
 *      patch_df.js / patch_blocks.js / patch_widget.js 的等价移植，锚点按编辑器 bundle 的压缩变量名适配）：
 *      - num：数值分派器（Decimal）改原生快路径 + 整数快路径 + 12 位小数收敛，暴露 __k4pNative 开关
 *      - rt ：解释器热路径（get_list_id WeakMap 缓存 / Promise 判定 / 时钟绑定 / 时间片 1/64 /
 *             数值分派 / must_yield 与 after_potential_blocker 短路 / get_var_or_list 去重查）
 *      - df ：provider 域函数整数快路径（math_arithmetic / lists_replace / change_variable）
 *      - blk：常用积木安全修正（text_join / EQ,NEQ / AND,OR / text_indexOf / text_length /
 *             text_select / lists_is_exist —— 与播放器 patch_blocks.js 的 SAFE 项一致，不改语义）
 *      - wdg：舞台变量/列表控件（隐藏跳过 + set_visible 补刷 + set_value 字符串先比）
 *      - main 额外给主窗口 webPreferences 加 backgroundThrottling:false（与播放器同步）
 *      播放器专属的 loader/compile/profiler 补丁（独立错误窗口、MIDI、代码生成器）不适用于编辑器，未移植
 */
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const opt = { check: false, restore: false, steps: null, target: path.join(__dirname, '..', 'dist', 'Kitten4编辑器') };
for (const a of args) {
  if (a === '--check') opt.check = true;
  else if (a === '--restore') opt.restore = true;
  else if (a.startsWith('--target=')) opt.target = a.slice(9);
  else if (a.startsWith('--steps=')) opt.steps = a.slice(8).split(',');
}

const MARK = {
  sel: '[k4p] 工作区加载失败',
  html: './k4p-perf.js',
  cull: './k4p-cull.js',
  quiet: './k4p-quiet.js',
  swap: './k4p-cloudswap.js',
  srch: './k4p-search.js',
  proc: './k4p-proc.js',
  vsel: './k4p-vsel.js',
  sbar: './k4p-sbar.js',
  load: './k4p-load.js',
  ux: './k4p-ux.js',
  main: '/* k4p-perf-bootstrap',
};

function findBundle(root) {
  const dir = path.join(root, 'resources', 'app', 'build');
  const f = fs.readdirSync(dir).find((x) => /^kitten\.[0-9a-f]+\.js$/.test(x));
  return f ? path.join(dir, f) : null;
}

function findPainterChunks(root) {
  const dir = path.join(root, 'resources', 'app', 'build');
  return fs
    .readdirSync(dir)
    .filter((x) => /^\d+\.[0-9a-f]+\.js$/.test(x))
    .map((x) => path.join(dir, x))
    .filter((f) => {
      try { return fs.readFileSync(f, 'utf8').includes('at(e.exportSVG())'); } catch (_) { return false; }
    });
}

/**
 * 造型（画板）导出：paper.js 的 Layer#exportSVG 返回的是 <svg>，不是 <g>。
 * 原实现把它直接塞进外层 <svg>，于是产物变成 <svg><svg transform=...>…</svg></svg>。
 * 内层 <svg> 是一个新视口，会按自身视口裁剪（且 Chromium 对嵌套 svg 的 transform 处理
 * 与 <g> 不同），实测 <img> 渲染出来一个不透明像素都没有 —— 造型保存后整只消失。
 * 手绘的帧是 Group，导出是 <g>，所以只有「导入的 SVG / 位图」这条路径会中招。
 *
 * 修法：把内层 <svg> 换成 <g>，属性照搬（宽高/viewBox/xmlns 丢掉，定位靠外层算好的
 * scale/translate），子节点整体搬过去。
 */
const SVG_FIX = (v) =>
  v + '="svg"===(' + v + ').nodeName?/*k4p-svg*/function(x){' +
  'var g=document.createElementNS("http://www.w3.org/2000/svg","g");' +
  'for(var i=0;i<x.attributes.length;i++){var a=x.attributes[i];' +
  '/^(width|height|viewBox|xmlns|xmlns:xlink)$/.test(a.name)||g.setAttribute(a.name,a.value)}' +
  'for(;x.firstChild;)g.appendChild(x.firstChild);return g}(' + v + '):' + v + ',';

const SVG_EDIT = {
  name: '造型导出：内层 <svg> → <g>（导入 SVG 保存后消失）',
  already: (s) => (s.split('/*k4p-svg*/').length - 1) >= 2,
  apply: (s) => {
    let out = s;
    let n = 0;
    for (const probe of ['h=at(e.exportSVG()),', 's=at(n.exportSVG()),']) {
      if (!out.includes(probe)) continue;
      const v = probe[0];
      out = out.replace(probe, probe + SVG_FIX(v));
      n++;
    }
    return n ? out : null;
  },
};

const DES_OLD =
  'get_descendants=function(e,t){void 0===e&&(e=!1),void 0===t&&(t=!1);for(var n=[this],r=this.get_children(e),i=0;i<r.length;i++){var o=r[i];t&&o.is_shadow()||n.push.apply(n,o.get_descendants(e,t))}return n}';

const DES_NEW =
  'get_descendants=function(e,t){void 0===e&&(e=!1),void 0===t&&(t=!1);' +
  'var n=[this],k=this.get_children(e),st=[];' +
  'for(var i=k.length-1;i>=0;i--)st.push(k[i]);' +
  'for(;st.length;){var o=st.pop();if(t&&o.is_shadow())continue;n.push(o);' +
  'var k2=o.get_children(e);for(var q=k2.length-1;q>=0;q--)st.push(k2[q])}return n}';

const SEL_OLD_200 = ',200)}else this.select_workspace(a,s)';
const SEL_NEW_0 = ',0)}else this.select_workspace(a,s)';

const SEL_OLD_ERR = 'catch(e){console.log(e)}finally{l&&(l.style.display="none")}';
const SEL_NEW_ERR =
  'catch(e){console.error("[k4p] 工作区加载失败",e);' +
  'try{r.select_workspace(a,s)}catch(e2){console.error("[k4p] 工作区加载仍失败",e2)}}' +
  'finally{l&&(l.style.display="none")}';

const MUT_HEAD = 'generate_mutate_op=function(e,t,n){';
const MUT_TAIL = '},e.prototype.generate_edit_field_op=';

/**
 * 平移从 SVG transform 属性挪到 CSS transform。
 *
 * 官方 translate() 给画布 <g> 写 transform="translate(x, y) scale(s)"。
 * 属性一变，整个 SVG 子树（37000+ 节点）就 layout 脏；cull 每帧读 getScreenCTM()
 * 会把它 flush 出来，拖视角一帧 240ms。改成：
 *   attribute = "translate(0, 0) scale(s)"   // 只留 scale，get_scale() 还要读
 *   style.transform = "translate(xpx,ypx) scale(s)"  // 真正的平移，不触 layout
 * CSS transform 覆盖 attribute，所以视觉等价；get_relative_xy() 本来就会读 style 里的
 * translate，实测 CTM/rect/get_svg_xy 与官方逐项相同。
 * 注意别加 will-change：整块画布 raster 成大纹理会更慢（实测 220ms）。
 */
const PAN_OLD =
  'e.prototype.translate=function(e,t){if(this.use_workspace_drag_surface_&&this.is_drag_surface_active_&&this.workspace_drag_surface_)' +
  'this.workspace_drag_surface_.translate_surface(e+this.offset[0],t+this.offset[1]);else{' +
  'var n="translate("+e+", "+t+") scale("+this.scale+")";' +
  'null!=this.svg_block_canvas_&&this.svg_block_canvas_.setAttribute("transform",n),' +
  'null!=this.svg_bubble_canvas_&&this.svg_bubble_canvas_.setAttribute("transform",n)}' +
  'this.block_drag_surface_&&this.block_drag_surface_.translate_and_scale_group(e+this.offset[0],t+this.offset[1],this.scale)}';

const PAN_NEW =
  'e.prototype.translate=function(e,t){/*k4p-pan*/' +
  'if(this.use_workspace_drag_surface_&&this.is_drag_surface_active_&&this.workspace_drag_surface_)' +
  'this.workspace_drag_surface_.translate_surface(e+this.offset[0],t+this.offset[1]);else{' +
  'var a="translate(0, 0) scale("+this.scale+")",n="translate("+e+"px,"+t+"px) scale("+this.scale+")",' +
  'c=this.svg_block_canvas_,b=this.svg_bubble_canvas_;' +
  'null!=c&&(c.getAttribute("transform")!==a&&c.setAttribute("transform",a),c.style.transform=n),' +
  'null!=b&&(b.getAttribute("transform")!==a&&b.setAttribute("transform",a),b.style.transform=n)}' +
  'this.block_drag_surface_&&this.block_drag_surface_.translate_and_scale_group(e+this.offset[0],t+this.offset[1],this.scale)}';

const PAND_OLD =
  'var t="translate("+(e[0]-this.offset[0])+", "+(e[1]-this.offset[1])+") scale("+this.scale+")";' +
  'null!=this.svg_block_canvas_&&this.svg_block_canvas_.setAttribute("transform",t),' +
  'null!=this.svg_bubble_canvas_&&this.svg_bubble_canvas_.setAttribute("transform",t)';

const PAND_NEW =
  'var t="translate(0, 0) scale("+this.scale+")",u="translate("+(e[0]-this.offset[0])+"px,"+(e[1]-this.offset[1])+"px) scale("+this.scale+")";' +
  '/*k4p-pan*/null!=this.svg_block_canvas_&&(this.svg_block_canvas_.setAttribute("transform",t),this.svg_block_canvas_.style.transform=u),' +
  'null!=this.svg_bubble_canvas_&&(this.svg_bubble_canvas_.setAttribute("transform",t),this.svg_bubble_canvas_.style.transform=u)';

const PANS_OLD =
  'var r=function(t){var n=t.getAttribute("transform"),r="scale("+e+")";t.setAttribute("transform",n?n.replace(/scale\\([0-9\\.]+\\)/,r):r)};';

const PANS_NEW =
  'var r=function(t){/*k4p-pan*/var n=t.getAttribute("transform"),r="scale("+e+")";' +
  't.setAttribute("transform",n?n.replace(/scale\\([0-9\\.]+\\)/,r):r);' +
  'var q=t.style.transform;q&&(t.style.transform=q.replace(/scale\\([0-9\\.]+\\)/,r))};';

/**
 * 画布内容搬进 / 搬出拖拽层（workspace drag surface）时，原来的做法是把
 * canvas 的 transform **attribute** 重置成 translate(0,0)。
 * 平移改到 CSS 之后 attribute 本来就是 0，可 style 里还留着上一帧的 translate，
 * 而 CSS 覆盖 attribute —— 内容一进 surface 就多偏一个旧 scroll，
 * 视觉上就是「按下鼠标视角猛跳一下、松开又跳回来」。
 * 所以搬家时把 style 也一起清零（scale 保留给 surface 的缩放）。
 */
const PANSURF_OLD =
  'i.firstElementChild&&i.firstElementChild.setAttribute("transform","translate(0, 0) scale("+r+")"),' +
  'i.lastElementChild&&i.lastElementChild.setAttribute("transform","translate(0, 0) scale("+r+")")';

const PANSURF_NEW =
  'i.firstElementChild&&(i.firstElementChild.setAttribute("transform","translate(0, 0) scale("+r+")"),' +
  '/*k4p-pan*/i.firstElementChild.style.transform="translate(0px, 0px) scale("+r+")"),' +
  'i.lastElementChild&&(i.lastElementChild.setAttribute("transform","translate(0, 0) scale("+r+")"),' +
  'i.lastElementChild.style.transform="translate(0px, 0px) scale("+r+")")';

/**
 * 浮层里「拖动排序」的绿线预览（变量 / 列表 / 声音 / MIDI 面板）。
 *
 * 用的第三方拖拽库（Sortable + guides）有个 `getRect(el, isInForeignObject)`：
 * 第二个参数为真时把所有 rect 值除以 `window.devicePixelRatio`。而这三个面板传的是
 * `Object(te.j)()` —— 这个 `j` 其实是「是不是 Windows」，不是「在不在 foreignObject 里」，
 * 所以 Windows 上恒为真。
 *
 * 绿线 `<div class="guides-x">` 是 `document.body.appendChild()` 进来的 `position:fixed`
 * 元素，坐标就是视口 CSS px；命中判定用的也是 `clientX/clientY`。两边同一坐标系，
 * 根本不该再除 DPR。除了就变成「所有坐标缩到 1/DPR」：
 *   - 100% 缩放（DPR 1.25）：绿线画在正确位置的 80% 处（上下左右一起偏），
 *     且 mouseClosest / guidesTargetIndex 也跟着偏 → 松手后落点错。
 *   - 80% 缩放（DPR 1.0）：除法正好是 no-op → **只有这一档是准的**（用户反馈）。
 *
 * 修法：`getRect` 直接返回原始 rect（保留第二个形参，调用点不用动）。
 */
const GETRECT_OLD =
  't.default=function(e,t=!1){if(t){const t=window.devicePixelRatio,n=e.getBoundingClientRect();' +
  'return{x:n.x/t,y:n.y/t,width:n.width/t,height:n.height/t,top:n.top/t,right:n.right/t,bottom:n.bottom/t,left:n.left/t}}' +
  'return e.getBoundingClientRect()}';

const GETRECT_NEW = 't.default=function(e,t=!1){/*k4p-guide*/return e.getBoundingClientRect()}';


/**
 * 撤销栈的 op 生成：原来是「整棵子树全删 + 全插」。
 * 点一次 if 的 +/- 时子树有 520 块，于是生成 1041 个 op，每个都过一遍 CRDT 文档 —— 实测 15.9 秒。
 * 实际变化只有「if 块自己的条目 + 1 个新 shadow 块 + 1 条连接」，所以改成子树 diff：
 * 只对消失/新增/变化的块与连接生成 op，op 数从 1041 降到个位数。
 */
const MUT_NEW =
  MUT_HEAD +
  '/*k4p-mut: 子树 diff，op 数从 O(子树) 降到 O(实际变化)*/' +
  'var r=n||this.get_current_ws_json(),' +
  'a=this.Blink.json.get_block_data_by_id(r,e),' +
  's=t,c=[];' +
  'try{if(window.__k4pDocOn){window.__k4pDoc=r;window.__k4pNew=s;window.__k4pMgr=this;window.__k4pOps=c}}catch(_){}' +
  'var okOld=!!(a&&a.blocks&&a.blocks[e]&&s&&s.blocks);' +
  // 判等必须对称！canon 会把空串 / 空对象整个丢掉：
  // 旧块 shadows 全是空串时 canon 里没有 shadows 键，新块多出一个非空影子（比如
  // lists_get_value 从 last 切回 first 时补回 INDEX 影子）canon 里就有 shadows 键；
  // 只查「旧键都在新里」会误判没变 → 不替换 block JSON → doc 缺 shadows.INDEX，
  // 之后把变量拖进 INDEX 会被 generate_connect_op 当成 statement、跳过删影子，
  // 留下「影子 + 真积木」两条 INDEX 连接 → 编译报「当前角色编译错误」。
  'var eq=function(a,b){' +
  'if(a===b)return!0;' +
  'if(a===null||b===null||typeof a!=="object"||typeof b!=="object")return!1;' +
  'if(Array.isArray(a)!==Array.isArray(b))return!1;' +
  'if(Array.isArray(a)){if(a.length!==b.length)return!1;' +
  'for(var i=0;i<a.length;i++)if(!eq(a[i],b[i]))return!1;return!0}' +
  'var ka=Object.keys(a),kb=Object.keys(b);' +
  'if(ka.length!==kb.length)return!1;' +
  'for(var i=0;i<ka.length;i++){var kk=ka[i];if(!(kk in b)||!eq(a[kk],b[kk]))return!1}return!0};' +
  'var canon=function(v){' +
  'if(v===null||v===void 0)return "";' +
  'if(typeof v!=="object")return v;' +
  'if(Array.isArray(v)){var ar=[];for(var i=0;i<v.length;i++){var x=canon(v[i]);if(x!=="")ar.push(x)}return ar.length?ar:""}' +
  'var o={},ks=Object.keys(v);' +
  'for(var i=0;i<ks.length;i++){var kk=ks[i];' +
  'if(kk==="location"||kk==="field_constraints"||kk==="field_extra_attr")continue;' +
  'var y=canon(v[kk]);if(y!=="")o[kk]=y}' +
  'return Object.keys(o).length?o:""};' +
  // mutation 必须严格两边一致：doc 里空 mutation 归一化后是 ""，
  // canon 会把空串当"没有该字段"丢掉 → 子集比较判成"没变" → 加 else if 层时
  // doc 的 mutation 停在旧值，连接却多了 IF1/DO1 → 编译报"当前角色编译错误"，
  // 或编译按旧 mutation 生成 → 新分支运行一次就没了。
  'var mutSig=function(b){' +
  'var m=b&&b.mutation;if(m===null||m===void 0)return "";var s=String(m);if(!s)return "";' +
  'var re=/([a-zA-Z_:][-a-zA-Z0-9_:.]*)="([^"]*)"/g,kv={},x;' +
  'while((x=re.exec(s)))if(x[1]!=="xmlns")kv[x[1]]=x[2];' +
  'var ks=Object.keys(kv).sort(),out=[];' +
  'for(var i=0;i<ks.length;i++){var k=ks[i],v=kv[k];if(v===""||v==="0")continue;out.push(k+"="+v)}' +
  'return out.join("&")};' +
  'var same=function(a,b){return mutSig(a)===mutSig(b)&&eq(canon(a),canon(b))};' +
  // 兜底：doc 里查不到这个块（极罕见），按官方做法整棵子树全删全插，绝不丢事件
  'if(!okOld){' +
  'if(a&&a.blocks){' +
  'var pl=a.blocks[e]&&a.blocks[e].parent_id;' +
  'if(pl&&r.connections&&r.connections[pl]&&r.connections[pl][e]){' +
  'c.push((0,i.removeOp)(["connections",pl,e]));' +
  '(pend[pl]=pend[pl]||{})[e]=r.connections[pl][e]}' +
  'for(k in a.blocks)if(a.blocks.hasOwnProperty(k)){' +
  'c.push((0,i.removeOp)(["connections",k]));c.push((0,i.removeOp)(["blocks",k]))}' +
  'var ac=a.comments||{};for(k in ac)if(ac.hasOwnProperty(k))c.push((0,i.removeOp)(["comments",k]))}' +
  'if(s&&s.blocks){' +
  'for(k in s.blocks)if(s.blocks.hasOwnProperty(k))c.push((0,i.insertOp)(["blocks",k],s.blocks[k]));' +
  'var sc=s.connections||{};' +
  'for(k in sc)if(sc.hasOwnProperty(k)){c.push((0,i.insertOp)(["connections",k],{}));' +
  'for(ch in sc[k])if(sc[k].hasOwnProperty(ch))c.push((0,i.insertOp)(["connections",k,ch],sc[k][ch]))}' +
  'var sk=s.comments||{};for(k in sk)if(sk.hasOwnProperty(k))c.push((0,i.insertOp)(["comments",k],sk[k]))}' +
  'for(p in pend)if(pend.hasOwnProperty(p))for(ch in pend[p])if(pend[p].hasOwnProperty(ch))' +
  'c.push((0,i.insertOp)(["connections",p,ch],pend[p][ch]));' +
  'return c.length?c.reduce(o.type.compose,null):null}' +
  'var ob=a.blocks,nb=s.blocks,oc=a.connections||{},nc=s.connections||{},' +
  'ocm=a.comments||{},ncm=s.comments||{},rmo=[],rset={},pend={},k,p,ch,ov,nv,id,pid,isNew,tt;' +
  'for(k in ob)if(ob.hasOwnProperty(k)&&(!nb[k]||!same(ob[k],nb[k])))rmo.push(k);' +
  'for(k=0;k<rmo.length;k++)rset[rmo[k]]=1;' +
  'for(k=0;k<rmo.length;k++){' +
  'id=rmo[k],pid=ob[id].parent_id;' +
  'if(pid&&!rset[pid]&&oc[pid]&&oc[pid][id]){' +
  'c.push((0,i.removeOp)(["connections",pid,id]));' +
  '(pend[pid]=pend[pid]||{})[id]=oc[pid][id]}}' +
  'for(k=0;k<rmo.length;k++){' +
  'c.push((0,i.removeOp)(["connections",rmo[k]]));' +
  'c.push((0,i.removeOp)(["blocks",rmo[k]]))}' +
  'for(k in ocm)if(ocm.hasOwnProperty(k)&&(!ncm[k]||rset[k]))c.push((0,i.removeOp)(["comments",k]));' +
  'for(k in nb)if(nb.hasOwnProperty(k)&&(!ob[k]||rset[k]))c.push((0,i.insertOp)(["blocks",k],nb[k]));' +
  'for(k in nb)if(nb.hasOwnProperty(k)){' +
  'isNew=!ob[k]||rset[k],tt=nc[k];' +
  'if(isNew){' +
  'c.push((0,i.insertOp)(["connections",k],{}));' +
  'if(tt)for(ch in tt)if(tt.hasOwnProperty(ch))c.push((0,i.insertOp)(["connections",k,ch],tt[ch]));' +
  'continue}' +
  'if(tt)for(ch in tt)if(tt.hasOwnProperty(ch)){' +
  'ov=oc[k]?oc[k][ch]:void 0,nv=tt[ch];' +
  'if(!ov)c.push((0,i.insertOp)(["connections",k,ch],nv));' +
  'else if(!same(ov,nv))c.push((0,i.removeOp)(["connections",k,ch])),c.push((0,i.insertOp)(["connections",k,ch],nv))}}' +
  'for(p in oc)if(oc.hasOwnProperty(p)&&!rset[p])' +
  'for(ch in oc[p])if(oc[p].hasOwnProperty(ch)&&(!nc[p]||!nc[p][ch]))c.push((0,i.removeOp)(["connections",p,ch]));' +
  'for(k in ncm)if(ncm.hasOwnProperty(k)&&(!ocm[k]||rset[k]))c.push((0,i.insertOp)(["comments",k],ncm[k]));' +
  'for(p in pend)if(pend.hasOwnProperty(p))' +
  'for(ch in pend[p])if(pend[p].hasOwnProperty(ch))c.push((0,i.insertOp)(["connections",p,ch],pend[p][ch]));' +
  'try{window.__k4pMut&&(window.__k4pMut.n++,window.__k4pMut.ops+=c.length)}catch(_){}' +
  'return c.length?c.reduce(o.type.compose,null):null' +
  '}';

const MAIN_BOOT =
  '/* k4p-perf-bootstrap：渲染/编辑共用，等价于播放器里的同款开关 */\n' +
  '(function(){try{var e=require("electron"),a=e&&e.app;if(!a||!a.commandLine)return;' +
  'a.commandLine.appendSwitch("disable-renderer-backgrounding");' +
  'a.commandLine.appendSwitch("disable-background-timer-throttling");' +
  'a.commandLine.appendSwitch("enable-gpu-rasterization");' +
  'a.commandLine.appendSwitch("ignore-gpu-blocklist");}catch(_){}})();\n';

/**
 * 整页缩放（等价浏览器 Ctrl+加 / Ctrl+减 / Ctrl+0）。
 * 编辑器自己只有积木区的缩放（Ctrl+滚轮 / 右下角百分比），侧栏、顶部工具栏、弹窗尺寸固定，
 * 大屏上这些固定像素的 UI 占比就很大。webContents.setZoomFactor 是 Chromium 的页面缩放，
 * 所有元素一起缩，布局会重新排版，跟网页版表现一致。
 * 值存 userData/k4p-zoom.json（和安装版共用的 userData 里放独立文件，不影响安装版）。
 */
const MAIN_ZOOM = `/* k4p-zoom：整页缩放，所有界面元素一起缩（只作用于本副本） */
(function(){try{
var E=require("electron"),app=E.app,fs=require("fs"),path=require("path");
if(!app||!app.on)return;
var MIN=0.5,MAX=2,STEP=0.05,FILE=path.join(app.getPath("userData"),"k4p-zoom.json"),f=1;
try{var j=JSON.parse(fs.readFileSync(FILE,"utf8"));if(typeof j.factor==="number"&&j.factor>=MIN&&j.factor<=MAX)f=j.factor;}catch(_){}
function save(){try{fs.writeFileSync(FILE,JSON.stringify({factor:f}))}catch(_){}}
function clamp(v){v=Math.round(v*100)/100;return v<MIN?MIN:v>MAX?MAX:v}
function toast(wc){
  var txt="界面缩放 "+Math.round(f*100)+"%";
  var js='(function(t){var d=document.getElementById("k4p-zoom-tip");if(!d){d=document.createElement("div");d.id="k4p-zoom-tip";d.style.cssText="position:fixed;z-index:2147483647;left:50%;bottom:96px;transform:translateX(-50%);padding:6px 14px;border-radius:6px;background:rgba(24,26,30,.88);color:#fff;font:13px/1.5 system-ui,-apple-system,sans-serif;pointer-events:none;opacity:0;transition:opacity .18s";document.body.appendChild(d);}d.textContent=t;d.style.opacity="1";clearTimeout(window.__k4pZoomTip);window.__k4pZoomTip=setTimeout(function(){d.style.opacity="0"},800);})('+JSON.stringify(txt)+')';
  try{wc.executeJavaScript(js)}catch(_){}
}
function apply(wc,tip){try{wc.setZoomFactor(f)}catch(_){}if(tip)toast(wc)}
function bind(wc){
  try{wc.setVisualZoomLevelLimits(1,1)}catch(_){}
  wc.on("dom-ready",function(){apply(wc)});
  wc.on("did-finish-load",function(){apply(wc)});
  wc.on("before-input-event",function(ev,inp){
    if(inp.type!=="keyDown"||!(inp.control||inp.meta))return;
    var k=inp.key,n=null;
    if(k==="="||k==="+")n=clamp(f+STEP);
    else if(k==="-")n=clamp(f-STEP);
    else if(k==="0")n=1;
    else return;
    ev.preventDefault();
    if(n===f)return;
    f=n;save();apply(wc,true);
  });
}
app.on("web-contents-created",function(_,wc){bind(wc)});
app.whenReady().then(function(){try{E.BrowserWindow.getAllWindows().forEach(function(w){apply(w.webContents)})}catch(_){}});
}catch(_){}})();
`;


/**
 * 预载 / 打开作品加速（load 步骤）：把 block_data_json 读进工作区的链路。
 * 每项都在 bundle 里判断 window.__k4pLoadOn（由 k4p-load.js 按 ?k4p_load=0 / localStorage 设置，默认开）。
 */
const LOAD_EDITS = [
  {
    name: '文本测量 canvas 不挂 body（挂着的 canvas 每次测量会同步排版整棵脏 SVG）',
    tag: '/*k4p-load:measure*/',
    old:
      'e.prototype.measure_text=function(e,t){if(!this.canvas_context){var n=document.createElement("canvas");n.style.display="none",document.body.appendChild(n),this.canvas_context=n.getContext("2d")}return this.canvas_context.font=t,this.canvas_context.measureText(e).width}',
    new:
      'e.prototype.measure_text=function(e,t){/*k4p-load:measure*/if(window.__k4pLoadOn===!1){if(!this.canvas_context){var n=document.createElement("canvas");n.style.display="none",document.body.appendChild(n),this.canvas_context=n.getContext("2d")}return this.canvas_context.font=t,this.canvas_context.measureText(e).width}if(!this.canvas_context){var n=document.createElement("canvas");this.canvas_context=n.getContext("2d")}return this.__k4pFont!==t&&(this.canvas_context.font=t,this.__k4pFont=t),this.canvas_context.measureText(e).width}',
  },
  {
    name: 'respawn_shadow 已连接时不再解析影子 DOM 字符串',
    tag: '/*k4p-load:respawn*/',
    old:
      'e.prototype.respawn_shadow=function(){var e,t=this.get_source_block(),n=this.get_shadow_dom();if(t.get_workspace()&&!this.is_connected()&&n){',
    new:
      'e.prototype.respawn_shadow=function(){/*k4p-load:respawn*/var e,t=this.get_source_block();if(window.__k4pLoadOn!==!1&&(!t.get_workspace()||this.is_connected()))return;var n=this.get_shadow_dom();if(t.get_workspace()&&!this.is_connected()&&n){',
  },
  {
    name: 'string_to_dom 复用同一个 DOMParser',
    tag: '/*k4p-load:domparser*/',
    old: 'var n=(new DOMParser).parseFromString(e,"text/xml");return n&&n.firstChild',
    new:
      'var n=/*k4p-load:domparser*/(window.__k4pLoadOn!==!1&&(window.__k4pDP||(window.__k4pDP=new DOMParser))||new DOMParser).parseFromString(e,"text/xml");return n&&n.firstChild',
  },
  {
    name: '消息分词 tokenize_interpolation 按字符串缓存',
    tag: '/*k4p-load:tok*/',
    old: 'e.prototype.tokenize_interpolation=function(e){var t=[],n=e.split("");',
    new:
      'e.prototype.tokenize_interpolation=function(e){/*k4p-load:tok*/var __kt=this.__k4pTok;if(__kt&&this.__k4pTokMsg!==this.Msg)__kt=null;if(__kt&&__kt.has(e))return __kt.get(e);var t=[],n=e.split("");',
  },
  {
    name: '消息分词缓存写入（随 Msg 变化失效）',
    tag: '/*k4p-load:tok:set*/',
    old: 'i.length=0,f},e.prototype.get_svg_size=function(e){',
    new:
      'i.length=0,window.__k4pLoadOn!==!1&&(__kt||(__kt=new Map,this.__k4pTok=__kt,this.__k4pTokMsg=this.Msg),__kt.size<4000&&__kt.set(e,f.slice())),/*k4p-load:tok:set*/f},e.prototype.get_svg_size=function(e){',
  },
  {
    name: '读入工作区期间开启变量/列表下拉结果缓存（结束即清）',
    tag: '/*k4p-load:j2w*/',
    old: 'e.prototype.json_to_workspace=function(e,t){var n=this.events.get_group();',
    new:
      'e.prototype.json_to_workspace=function(e,t){/*k4p-load:j2w*/window.__k4pVdCache=window.__k4pLoadOn!==!1?new Map():null;var n=this.events.get_group();',
  },
  {
    name: '读入工作区结束时清掉下拉缓存',
    tag: '/*k4p-load:j2w:end*/',
    old: 'this.utils.stop_text_cache()}return i},e.prototype.render_blocks_and_comments=',
    new:
      'this.utils.stop_text_cache(),window.__k4pVdCache&&(window.__k4pVdStat&&(window.__k4pVdStat[2]=window.__k4pVdCache.size),window.__k4pVdCache=null)}/*k4p-load:j2w:end*/return i},e.prototype.render_blocks_and_comments=',
  },
  {
    name: 'get_variables_dropdown 命中缓存直接返回副本',
    tag: '/*k4p-load:vd*/',
    old: 'function R(e,t){var n=S({type:e,default_word:t,is_dropdown_options:!0});',
    new:
      'function R(e,t){/*k4p-load:vd*/var __c=window.__k4pVdCache;if(__c){var __k=e+"|"+t,__h=__c.get(__k);if(__h){window.__k4pVdStat&&window.__k4pVdStat[0]++;return __h.slice()}}var n=S({type:e,default_word:t,is_dropdown_options:!0});',
  },
  {
    name: 'get_variables_dropdown 未命中时写入缓存',
    tag: '/*k4p-load:vd:set*/',
    old: '"__add_list"}),n}function z(e,t,n){',
    new:
      '"__add_list"}),__c&&(__c.set(__k,n.slice()),window.__k4pVdStat&&window.__k4pVdStat[1]++),/*k4p-load:vd:set*/n}function z(e,t,n){',
  },
];

/**
 * 从播放器副本同步的运行时性能补丁。
 * 每项 = { step, name, tag, old, new }；tag 用于幂等判断（打过就一定在文件里），
 * old 必须在原版 bundle 里恰好出现一次（apply 里会校验次数，否则报 FAIL 不动文件）。
 * step 供 --steps= 单独开关：num / rt / df / blk / wdg。
 */
const RT_PATCHES = [
  // ---------- num：数值分派（播放器 patch_num.js + patch_rt.js 的 NEW_NUM）----------
  {
    step: 'num',
    name: '数值分派改原生快路径（+ 整数快路径 + 12 位收敛，可 __k4pNative(0) 回退）',
    tag: 'window.__k4pNative=function(v){__k4native=v?1:0}',
    old:
      '};function h(e,t,n){try{return("ADD"!==n||r.isNumber(e)&&r.isNumber(t))&&("DIVIDE"!==n||0!==t&&"0"!==t)' +
      '?d[n](new i.Decimal(e),new i.Decimal(t)):p[n](e,t)}catch(r){return p[n](e,t)}}',
    new:
      '};window.__k4num={_:d,p:p,D:i.Decimal};var __k4native=window.__k4pNativeDefault===0?0:1;' +
      'window.__k4pNative=function(v){__k4native=v?1:0};function h(e,t,n){' +
      'if(__k4native){' +
      'var w="ADD"===n?e+t:"MINUS"===n?e-t:"MULTIPLY"===n?e*t:"DIVIDE"===n?e/t:Math.pow(e,t);' +
      'if("number"==typeof w&&w===w&&w!==1/0&&w!==-1/0){if(w>-8e3&&w<8e3){var rr=Math.round(w*1e12)/1e12;if(rr!==w)return rr}return w}' +
      'if("number"==typeof w)return w}' +
      'try{' +
      'if("DIVIDE"!==n&&"POWER"!==n&&e===(e|0)&&t===(t|0)){var q=p[n](e,t);if(q===(q|0))return q}' +
      'if("DIVIDE"===n&&e===(e|0)&&t===(t|0)&&0!==t&&0===e%t)return e/t;' +
      'return("ADD"!==n||r.isNumber(e)&&r.isNumber(t))&&("DIVIDE"!==n||0!==t&&"0"!==t)' +
      '?d[n](new i.Decimal(e),new i.Decimal(t)):p[n](e,t)' +
      '}catch(x){return p[n](e,t)}}',
  },
  // ---------- rt：解释器热路径（播放器 patch_rt.js）----------
  {
    step: 'rt',
    name: 'get_list_id WeakMap 缓存反查',
    tag: 'this.__k4lidC',
    old:
      'e.prototype.get_list_id=function(e,t){var n=this.variables;for(var r in n){' +
      'if(n[r]===e&&void 0!==this.variable_specs[r]&&void 0!==this.variable_specs[r].type&&"list"==this.variable_specs[r].type)return r}' +
      'var i=this.entity_variables[t];for(var r in i){' +
      'if(i[r]===e&&void 0!==this.variable_specs[r]&&void 0!==this.variable_specs[r].type&&"list"==this.variable_specs[r].type)return r}}',
    new:
      'e.prototype.get_list_id=function(e,t){' +
      'var C=this.__k4lidC;if(void 0===C)this.__k4lidC=C=new WeakMap;' +
      'else if(null!=e&&"object"==typeof e){var hk=C.get(e);if(void 0!==hk){' +
      'if(this.variables[hk]===e)return hk;var EV=this.entity_variables[t];if(EV&&EV[hk]===e)return hk}}' +
      'var n=this.variables;for(var r in n){' +
      'if(n[r]===e&&void 0!==this.variable_specs[r]&&void 0!==this.variable_specs[r].type&&"list"==this.variable_specs[r].type){' +
      'if(null!=e&&"object"==typeof e)C.set(e,r);return r}}' +
      'var i=this.entity_variables[t];for(var r in i){' +
      'if(i[r]===e&&void 0!==this.variable_specs[r]&&void 0!==this.variable_specs[r].type&&"list"==this.variable_specs[r].type){' +
      'if(null!=e&&"object"==typeof e)C.set(e,r);return r}}}',
  },
  {
    step: 'rt',
    name: '域函数调用 Promise.resolve → instanceof Promise',
    tag: 'o instanceof Promise',
    old: 'if(null!=o){if(Promise.resolve(o)===o){',
    new: 'if(null!=o){if(o instanceof Promise){',
  },
  {
    step: 'rt',
    name: '_wall_clock_now 首次绑定后直接调用',
    tag: 'window.__k4now',
    old:
      'e.prototype._wall_clock_now=function(){return"undefined"!=typeof performance&&void 0!==performance.now' +
      '?performance.now():(new Date).getTime()}',
    new:
      'e.prototype._wall_clock_now=window.__k4now||(window.__k4now=' +
      '"undefined"!=typeof performance&&void 0!==performance.now?performance.now.bind(performance)' +
      ':function(){return(new Date).getTime()})',
  },
  {
    step: 'rt',
    name: 'warp 时间片每 64 次迭代查一次时钟',
    tag: 'this.n_warp_iterations&63',
    old:
      'this.deterministic_mode||t||(t=this.warp_tick_start+this.warp_interpreter_millisecond_time_limit<' +
      'this.run_mgr.wall_clock_now());',
    new:
      'this.deterministic_mode||t||0!==(this.n_warp_iterations&63)||(t=this.warp_tick_start+' +
      'this.warp_interpreter_millisecond_time_limit<this.run_mgr.wall_clock_now());',
  },
  {
    step: 'rt',
    name: 'must_yield 短路（未阻塞且组未变时直接查 dispose 表）',
    tag: 'M.interpreters_needing_dispose[G]',
    old:
      'e.prototype.must_yield=function(){return this.run_mgr.current_interpreter_must_yield(' +
      'this.original_identities.interpreter_id,this.metadata.group_id)}',
    new:
      'e.prototype.must_yield=function(){var M=this.run_mgr,G=this.original_identities.interpreter_id;' +
      'if(M.running_interpreter_was_blocked||M.running_group_changed)return M.current_interpreter_must_yield(G,this.metadata.group_id);' +
      'return M.interpreters_needing_dispose[G]!=null||!0===M.interpreters_needing_dispose_force[G]}',
  },
  {
    step: 'rt',
    name: 'step_after_potential_blocker 短路',
    tag: 'var G=this.root_block_id',
    old:
      'e.prototype.step_after_potential_blocker=function(e,t,n,r,i){return this.current_frame.program_counter[r]=i,' +
      'this.run_mgr.current_interpreter_must_yield(this.root_block_id,this.metadata.group_id)||this.program_state.did_proc_yield}',
    new:
      'e.prototype.step_after_potential_blocker=function(e,t,n,r,i){this.current_frame.program_counter[r]=i;' +
      'var M=this.run_mgr;if(M.running_interpreter_was_blocked||M.running_group_changed)' +
      'return M.current_interpreter_must_yield(this.root_block_id,this.metadata.group_id)||this.program_state.did_proc_yield;' +
      'var G=this.root_block_id;' +
      'if(M.interpreters_needing_dispose[G]!=null||!0===M.interpreters_needing_dispose_force[G])return!0;' +
      'return this.program_state.did_proc_yield}',
  },
  {
    step: 'rt',
    name: 'get_var_or_list 变量只查一次表',
    tag: 'var K=this.variables[e]',
    old: 'return null==this.variables[e]&&(this.variables[e]=t),this.variables[e]}',
    new: 'var K=this.variables[e];return null==K&&(K=t,this.variables[e]=t),K}',
  },
  // ---------- df：provider（3 参数）域函数快路径（播放器 patch_df.js）----------
  {
    step: 'df',
    name: 'math_arithmetic 整数加减乘走原生',
    tag: 'case"MULTIPLY":return a*b}}return h(a,b,e.OP)',
    old: 'math_arithmetic:function(e,t,n){return h(e.A,e.B,e.OP)}',
    new:
      'math_arithmetic:function(e,t,n){var a=e.A,b=e.B;if(a===(a|0)&&b===(b|0)){switch(e.OP){' +
      'case"ADD":return a+b;case"MINUS":return a-b;case"MULTIPLY":return a*b}}return h(a,b,e.OP)}',
  },
  {
    step: 'df',
    name: 'lists_replace 合法下标直接赋值（越界/小数仍走 splice）',
    tag: 'a===(a|0)&&a>=0&&a<s.length?s[a]=e.VALUE',
    old:
      'lists_replace:function(e,t,n){o(e.VAR);var a=e.INDEX;if(void 0===a||!r.isNaN(a)&&r.isNumber(a)&&0!==a){' +
      'a=a>0?a-1:a;var s=e.VAR;"last"===e.TYPE&&(a=s.length-1),s.splice(a,1,e.VALUE),i(n,s)}}',
    new:
      'lists_replace:function(e,t,n){o(e.VAR);var a=e.INDEX;if(void 0===a||!r.isNaN(a)&&r.isNumber(a)&&0!==a){' +
      'a=a>0?a-1:a;var s=e.VAR;"last"===e.TYPE&&(a=s.length-1);' +
      'a===(a|0)&&a>=0&&a<s.length?s[a]=e.VALUE:s.splice(a,1,e.VALUE);i(n,s)}}',
  },
  {
    step: 'df',
    name: 'change_variable 整数走原生加减',
    tag: '?t.set_variable(i,o?s+a:s-a,n,r)',
    old:
      'change_variable:function(e,n,r){var i=e.valname,o=e.method||"increase",a=e.n,s=t.get_variable(i,n,r);' +
      '"object"!=typeof s&&t.set_variable(i,h(s,a,"increase"===o?"ADD":"MINUS"),n,r)}',
    new:
      'change_variable:function(e,n,r){var i=e.valname,o="increase"===(e.method||"increase"),a=e.n,s=t.get_variable(i,n,r);' +
      'if("object"!=typeof s){"number"==typeof s&&"number"==typeof a&&s===(s|0)&&a===(a|0)' +
      '?t.set_variable(i,o?s+a:s-a,n,r):t.set_variable(i,h(s,a,o?"ADD":"MINUS"),n,r)}}',
  },
  // ---------- blk：已整体撤销 ----------
  // 上一轮从 patch_blocks.js 同步到编辑器的 7 项 SAFE（EQ/NEQ、AND/OR、
  // text_indexOf/length/select、lists_is_exist、text_join）只在编辑器生效；
  // 播放器当前并未打这组补丁（patch_blocks.js status 全 ✗）。多项会改变
  // 积木求值结果（AND/OR 强制布尔、EQ/NEQ 原始值快路径），在「克隆体 +
  // 多层嵌套函数」里会改变分支走向，出现画笔进程被关掉的情况。
  // 为与播放器保持一致，这里不再应用 blk 组。
  // ---------- wdg：舞台数据控件同步（播放器 patch_widget.js）----------
  {
    step: 'wdg',
    name: 'update_variables 隐藏控件只记 pending 不刷新',
    tag: 'r.__k4pPend=void 0,r.set_value(e)',
    old:
      '{key:"update_variables",value:function(e){var t=this.core.components.get_draggable_container();' +
      't&&g()(e,(function(e,n){var r;null===(r=t.get_variable(n))||void 0===r||r.set_value(e)}))}}',
    new:
      '{key:"update_variables",value:function(e){var t=this.core.components.get_draggable_container();' +
      't&&g()(e,(function(e,n){var r;null===(r=t.get_variable(n))||void 0===r||' +
      '(!1===r.visible?r.__k4pPend=e:(r.__k4pPend=void 0,r.set_value(e)))}))}}',
  },
  {
    step: 'wdg',
    name: 'update_lists 隐藏控件只记 pending 不刷新',
    tag: 'r.__k4pPend=void 0,r.update_values(e)',
    old:
      '{key:"update_lists",value:function(e){var t=this.core.components.get_draggable_container();' +
      't&&g()(e,(function(e,n){var r;null===(r=t.get_list(n))||void 0===r||r.update_values(e)}))}}',
    new:
      '{key:"update_lists",value:function(e){var t=this.core.components.get_draggable_container();' +
      't&&g()(e,(function(e,n){var r;null===(r=t.get_list(n))||void 0===r||' +
      '(!1===r.visible?r.__k4pPend=e:(r.__k4pPend=void 0,r.update_values(e)))}))}}',
  },
  {
    step: 'wdg',
    name: '控件 set_visible 变可见时补刷 pending 值',
    tag: 'void 0!==this.__k4pPend){var P=this.__k4pPend',
    old:
      'set_draggable(e){this.is_draggable=e,this.emit_event("change",{draggable:this.is_draggable})}' +
      'set_visible(e){this.visible=e,this.emit_event("change",{visible:this.visible})}',
    new:
      'set_draggable(e){this.is_draggable=e,this.emit_event("change",{draggable:this.is_draggable})}' +
      'set_visible(e){this.visible=e,this.emit_event("change",{visible:this.visible});' +
      'if(e&&void 0!==this.__k4pPend){var P=this.__k4pPend;this.__k4pPend=void 0;' +
      '"function"==typeof this.set_value?this.set_value(P):"function"==typeof this.update_values&&this.update_values(P)}}',
  },
  {
    step: 'wdg',
    name: 'VariableWidget.set_value 先按 String 比较再赋值',
    tag: 'set_value(e){var s=""+e;if(this.value.text===s)return',
    old:
      'set_value(e){if(this.value.text===e)return;const t=this.value.width;' +
      'this.value.text=e,this.value.width!==t&&this.get_painter().repaint()}',
    new:
      'set_value(e){var s=""+e;if(this.value.text===s)return;const t=this.value.width;' +
      'this.value.text=s,this.value.width!==t&&this.get_painter().repaint()}',
  },
];

/** main/index.js：主窗口 webPreferences 加 backgroundThrottling:false（与播放器副本同步） */
const MAIN_THROTTLE = {
  name: '主窗口 backgroundThrottling:false',
  tag: 'webPreferences:{backgroundThrottling:!1,',
  old: 'webPreferences:{contextIsolation:!1,nodeIntegration:!0,',
  new: 'webPreferences:{backgroundThrottling:!1,contextIsolation:!1,nodeIntegration:!0,',
};

/**
 * 测试探针用：环境变量 K4P_MINIMIZE=1 时窗口就绪后不显示、直接最小化并跳过任务栏。
 * _probe/ed.js 默认带上这个变量，测试时不再弹窗抢焦点；不用后台脚本定时盯窗口，所以不会慢。
 */
const MAIN_MINIMIZE = {
  name: 'K4P_MINIMIZE=1 时窗口起始即最小化不显示',
  tag: '/*k4p-min*/',
  old: 'p.once("ready-to-show",(()=>{null==p||p.show()}))',
  new:
    'p.once("ready-to-show",(()=>{/*k4p-min*/' +
    'if("1"===process.env.K4P_MINIMIZE){try{p.setSkipTaskbar(!0),p.minimize()}catch(_){}return}' +
    'null==p||p.show()}))',
};

/**
 * 全局积木搜索（工具栏搜索 / Ctrl+F）：用过一次搜索后编辑掉帧。
 * 官方搜索组件常驻工作区 change 监听：搜索初始化后，每次改积木值都调用
 * workspace_to_json(整个工作区) 并同步搜索索引；每次拖完积木把全部块当 CHANGE 重算；
 * 每次点击都无条件 forceUpdate 整个搜索面板。配合 k4p-search.js（增量 json）一起用。
 */
const SRCH_EDITS = [
  {
    name: '搜索索引更新改增量序列化（不再每次改动整库 workspace_to_json）',
    tag: '/*k4p-srch:update*/',
    old: '},{key:"update_blocks",value:function(e){N.B.save_blocks();var t=w.a.get_state().theatre_state.current_entity,n=Blockly.json.workspace_to_json(Blockly.mainWorkspace);if(n){var r=!0,i=!1,o=void 0;try{for(var a,s=e[Symbol.iterator]();!(r=(a=s.next()).done);r=!0){var c=a.value;n.blocks[c].is_shadow||this.assemble_data(t,c,n)}}catch(e){i=!0,o=e}finally{try{r||null==s.return||s.return()}finally{if(i)throw o}}}}',
    new: '},{key:"update_blocks",value:function(e){/*k4p-srch:update*/N.B.save_blocks();var t=w.a.get_state().theatre_state.current_entity,n=window.__k4pSearchJson?window.__k4pSearchJson(e):Blockly.json.workspace_to_json(Blockly.mainWorkspace);if(n){var r=!0,i=!1,o=void 0;try{for(var a,s=e[Symbol.iterator]();!(r=(a=s.next()).done);r=!0){var c=a.value;n.blocks[c]&&!n.blocks[c].is_shadow&&this.assemble_data(t,c,n)}}catch(e){i=!0,o=e}finally{try{r||null==s.return||s.return()}finally{if(i)throw o}}}}',
  },
  {
    name: '拖拽结束不再把全部积木当 CHANGE 重算搜索索引',
    tag: '/*k4p-srch:enddrag*/',
    old: 'case"end_drag":var n=[];Blockly.mainWorkspace.get_all_blocks().forEach((function(e){e.is_insertion_marker||n.push(e.id)})),Object(tn.a)().refresh(n,ve.I.BlockEventType.CHANGE)',
    new: 'case"end_drag":/*k4p-srch:enddrag*/break',
  },
  {
    name: '搜索高亮清除只在真有选中时 forceUpdate（并清掉残留 focused id）',
    tag: '/*k4p-srch:highlight*/',
    old: '},{key:"remove_highlight_of_panel_and_workspace",value:function(){this.reset_panel_selected_block_set_position(),this.component_force_update();var e=Blockly.mainWorkspace.get_block_by_id(this.get_workspace_focused_block_id());e&&this.set_workspace_block_normal_style(e)}}',
    new: '},{key:"remove_highlight_of_panel_and_workspace",value:function(){/*k4p-srch:highlight*/var t=!!this.panel_selected_block_set_position||!!this.workspace_focused_block_id,e=this.workspace_focused_block_id;this.reset_panel_selected_block_set_position(),this.workspace_focused_block_id=void 0;if(e){var n=Blockly.mainWorkspace.get_block_by_id(e);if(n&&n.svg_group)try{this.set_workspace_block_normal_style(n)}catch(r){}}t&&this.component_force_update()}}',
  },
  {
    name: '删除积木不再整表克隆搜索索引',
    tag: '/*k4p-srch:remove*/',
    old: '},{key:"remove_blocks",value:function(e){for(var t=0;t<e.length;t++){var n=e[t];this.block_dataset=M()(this.block_dataset,[n]),this.block_extra_dataset=M()(this.block_extra_dataset,[n])}}}',
    new: '},{key:"remove_blocks",value:function(e){/*k4p-srch:remove*/for(var t=0;t<e.length;t++){var n=e[t];delete this.block_dataset[n],delete this.block_extra_dataset[n]}}}',
  },
  {
    name: '点搜索面板外时不再对整条事件路径做 innerHTML 大字符串比较',
    tag: '/*k4p-srch:clickout*/',
    old: '"remove_highlight_when_click_outsides",value:function(e){!e.composedPath().find((function(e){return"search_result_item"===e.id||e.innerHTML===Blockly.Msg.COLLAPSE_BLOCK||e.innerHTML===Blockly.Msg.EXPAND_BLOCK}))&&this.outlook_manager.remove_highlight_of_panel_and_workspace()}',
    new: '"remove_highlight_when_click_outsides",value:function(e){/*k4p-srch:clickout*/!e.composedPath().find((function(e){return"search_result_item"===e.id||!!e.children&&0===e.children.length&&(e.textContent===Blockly.Msg.COLLAPSE_BLOCK||e.textContent===Blockly.Msg.EXPAND_BLOCK)}))&&this.outlook_manager.remove_highlight_of_panel_and_workspace()}',
  },
  {
    name: '搜索范围：函数调用块索引被调用的函数名、块注释文字进索引（assemble_text 调 __k4pSearchText）',
    tag: '/*k4p-srch:text*/',
    old: 'var r=this.workspace.new_block(n.type,"copy".concat(n.id)),i=this.get_block_text(r,n,t);this.cache_key=r.id',
    new: 'var r=this.workspace.new_block(n.type,"copy".concat(n.id)),i=this.get_block_text(r,n,t);/*k4p-srch:text*/window.__k4pSearchText&&window.__k4pSearchText(n,t,i);this.cache_key=r.id',
  },
  {
    name: '注释文字编辑后刷新所属块的搜索索引（comment_text 事件里按注释 id 找父块）',
    tag: '/*k4p-srch:comment*/',
    old: 'key:"handle_block_change",value:function(e){var t=Blockly.mainWorkspace.get_block_by_id(e);if(t){for(var n=[],r=Blockly.xml.block_to_dom(t).nodeName.toLowerCase();t&&(this.block_text_extractor.block_is_nested(t)||"shadow"===r);)n.push(t.id),t=t.get_surround_parent();0===n.length&&(n=[e]),Object(tn.a)().refresh(n,ve.I.BlockEventType.CHANGE)}}',
    new: 'key:"handle_block_change",value:function(e){/*k4p-srch:comment*/var t=Blockly.mainWorkspace.get_block_by_id(e);if(!t&&Blockly.mainWorkspace.get_element_from_db){var c=Blockly.mainWorkspace.get_element_from_db(e);c&&c.get_parent_block&&(t=c.get_parent_block())}if(t){for(var n=[],r=Blockly.xml.block_to_dom(t).nodeName.toLowerCase();t&&(this.block_text_extractor.block_is_nested(t)||"shadow"===r);)n.push(t.id),t=t.get_surround_parent();0===n.length&&(n=[t.id]),Object(tn.a)().refresh(n,ve.I.BlockEventType.CHANGE)}}',
  },
  {
    name: '注释新增/删除事件延到同步赋值完成后再刷新索引（dispose 时块上还挂着旧注释）',
    tag: '/*k4p-srch:commentDefer*/',
    old: "case\"change\":if(\"collapsed\"===t.element)return void e.handle_collapsed_block(t.get_block_id());e.outlook_manager.remove_highlight_of_panel_and_workspace(),e.handle_block_change(t.get_block_id());break;",
    new: "case\"change\":if(\"collapsed\"===t.element)return void e.handle_collapsed_block(t.get_block_id());if(\"comment\"===t.element||\"comment_text\"===t.element){/*k4p-srch:commentDefer*/e.outlook_manager.remove_highlight_of_panel_and_workspace();var k=t.get_block_id();setTimeout((function(){e.handle_block_change(k)}),0);break}e.outlook_manager.remove_highlight_of_panel_and_workspace(),e.handle_block_change(t.get_block_id());break;",
  },

  {
    name: '搜索结果里的块注释段统一染成 #3882FF（渲染前拆注释标记 token）',
    tag: '/*k4p-srch:cmtcolor*/',
    old: "return b.createElement(\"div\",{className:\"display_text_wrap--1FGs9\",style:{backgroundColor:t}},$t()(r,(function(e,t){return b.createElement(\"span\",{key:t.toString(),className:$()(e.highlight?\"keyword_highlight\":\"\",ko,{autoResolveMultipleImports:!0,handleMissingStyleName:\"warn\"})},e.value)})))",
    new: "/*k4p-srch:cmtcolor*/return b.createElement(\"div\",{className:\"display_text_wrap--1FGs9\",style:{backgroundColor:t}},$t()(window.__k4pSearchMark?window.__k4pSearchMark(r):r,(function(e,t){return b.createElement(\"span\",{key:t.toString(),className:$()(e.highlight?\"keyword_highlight\":\"\",ko,{autoResolveMultipleImports:!0,handleMissingStyleName:\"warn\"}),style:e.comment?{color:window.__k4pSearch&&window.__k4pSearch.COMMENT_COLOR||\"#3882FF\"}:void 0},e.value)})))",
  },
];



/**
 * 自定义积木（函数）积木栏：函数按拼音排序（配合 k4p-proc.js 的 __k4pProcCmp；脚本没装载时退回按创建时间）。
 */
const PROC_EDITS = [
  {
    name: '函数列表按拼音/首字母排序（原来按创建时间）',
    tag: '/*k4p-proc:sort*/',
    old: ".sort((function(e,t){return r.procedures[e].created_timestamp-r.procedures[t].created_timestamp}))",
    new: ".sort((function(e,t){/*k4p-proc:sort*/return window.__k4pProcCmp?window.__k4pProcCmp(r.procedures[e],r.procedures[t]):r.procedures[e].created_timestamp-r.procedures[t].created_timestamp}))",
  },
];

/**
 * 变量/列表下拉选择面板：在 show_widget 前通知注入脚本本次选项带 __add_variable / __add_list，
 * 由 k4p-vsel.js 在面板 DOM 里加搜索框（只对变量/列表选择面板生效）。
 */
const VSEL_EDITS = [
  {
    name: '变量/列表下拉选择面板标记（show_editor 调 __k4pVselMark）',
    tag: '/*k4p-vsel:mark*/',
    old: 'r.change_editor_style(!0);o.show_widget({type:l(v,_)||"dropdown"',
    new: 'r.change_editor_style(!0);/*k4p-vsel:mark*/window.__k4pVselMark&&window.__k4pVselMark(u,r,d);o.show_widget({type:l(v,_)||"dropdown"',
  },
];


/**
 * 操作体验修复（ux 步骤）：三处 bundle 改动 + 注入 k4p-ux.js。
 *  - 函数头（procedures_2_defnoreturn 的 NAME 字段）在 mouseup 上弹重命名框；
 *    从字段上按下并拖动积木后松手也会走到这里 → 拖动过（超过拖动半径/正在拖积木/拖画布）直接跳过，
 *    没有移动的普通点击仍照旧进入重命名。
 *  - 搜索结果跳转 decide_jump：切角色是异步的（大角色还有加载遮罩），原来派发后立刻按块 id 找积木，
 *    找不到就丢掉 jump。改为交给 k4p-ux.js 的 __k4pJumpWhenReady：等目标积木出现在工作区后再聚焦/高亮；
 *    同角色且积木已在当前工作区时仍走原来的同步路径。
 *  - Ctrl+V 粘贴 _paste：鼠标位置由 k4p-ux.js 的 __k4pPastePos 给出（与右键粘贴同一套坐标换算），
 *    连续粘贴的右下偏移由 __k4pPasteDone 记账，只排自己这一串，不扫描其它积木/连接的覆盖；
 *    右键粘贴 / 复制并粘贴走原来的显式位置 / XML 坐标路径，行为不变。
 */
const UX_EDITS = [
  {
    name: '函数头拖动后松手不再触发重命名（未移动的点击仍可改名）',
    tag: '/*k4p-ux:rename*/',
    old: 'y.on_mouse_down=function(){return(0,r.__awaiter)(o,void 0,void 0,',
    new:
      'y.on_mouse_down=function(__k4e){/*k4p-ux:rename*/' +
      'if(window.__k4pUxOn!==!1){' +
      'var __kw=o&&(o.workspace||o.get_workspace&&o.get_workspace());' +
      'var __kg=__kw&&__kw.get_gesture&&__k4e&&__kw.get_gesture(__k4e);' +
      'if(__kg&&(__kg.is_dragging_block||__kg.has_exceeded_drag_radius||__kg.is_dragging_workspace))return}' +
      'return(0,r.__awaiter)(o,void 0,void 0,',
  },
  {
    name: '搜索结果跳转等切角色/加载完成后再定位（不再被加载动画打断）',
    tag: '/*k4p-ux:jump*/',
    old:
      'this.props.action_select_entity({current_entity:r,current_scene:n});' +
      'for(var o=Blockly.mainWorkspace.get_block_by_id(i),a=o?o.get_collapsed_surround_parent():void 0;' +
      'a&&a.get_collapsed_surround_parent();)a=a.get_collapsed_surround_parent();' +
      'a&&this.outlook_manager.set_focused_collapsed_surround_parent(a);' +
      'var s=a?a.id:i;this.focus_with_specific_poistion(s),this.outlook_manager.set_current_selection_focused_style(s)',
    new:
      '{/*k4p-ux:jump*/var __k4self=this,__k4sel={current_entity:r,current_scene:n},' +
      '__k4go=function(){' +
      'var o=Blockly.mainWorkspace.get_block_by_id(i),a=o?o.get_collapsed_surround_parent():void 0;' +
      'for(;a&&a.get_collapsed_surround_parent();)a=a.get_collapsed_surround_parent();' +
      'a&&__k4self.outlook_manager.set_focused_collapsed_surround_parent(a);' +
      'var s=a?a.id:i;__k4self.focus_with_specific_poistion(s),' +
      '__k4self.outlook_manager.set_current_selection_focused_style(s)};' +
      'if(Blockly.mainWorkspace.get_block_by_id(i)||!window.__k4pJumpWhenReady){' +
      'this.props.action_select_entity(__k4sel);__k4go()}' +
      'else{window.__k4pJumpWhenReady(i,__k4go,function(){__k4self.props.action_select_entity(__k4sel)})}}',
  },
  {
    name: 'Ctrl+V 粘贴默认落在鼠标位置，连续粘贴右下偏移（不再检测与其它积木重叠）',
    tag: '/*k4p-ux:paste*/',
    old:
      'if(t)l=t,u.move_by(o.vec2.fromValues(t.x,t.y));else{if(n){var h=this.get_origin_offset_in_pixels(),f=this.get_paste_offset();',
    new:
      '/*k4p-ux:paste*/var __k4pUse=!1;' +
      'if(!t&&n&&window.__k4pPastePos){var __k4p=window.__k4pPastePos(this,e);__k4p&&(t=__k4p,__k4pUse=!0)}' +
      'if(t)l=t,u.move_by(o.vec2.fromValues(t.x,t.y)),__k4pUse&&window.__k4pPasteDone&&window.__k4pPasteDone(this,u,l);' +
      'else{if(n){var h=this.get_origin_offset_in_pixels(),f=this.get_paste_offset();',
  },
  {
    // 注释（块注释）位置重算时，原来只要 parent_width_ 和 first_row_width 不同就把 relative_position_[0] 平移
    // (new-old)。加载/渲染中途块宽是瞬时值（比如子块还没渲染时 110，渲染完 496），于是每次重载工作区
    // （切角色、重开）或拖动块触发重渲染，注释都会被悄悄挪 386px；而且这种挪动不发事件，同步文档里还是旧坐标，
    // 切回角色时看起来就像"变回原地"。这里不再在 reposition 里改相对坐标：注释位置以用户拖出来的
    // / 存档里的 relative_position_ 为准（不改序列化格式，块宽度变化不再把注释推走）。
    name: '注释位置不再随块宽瞬时变化漂移（拖完切角色/动积木不再回退或变形）',
    tag: '/*k4p-ux:cmtpos*/',
    old:
      'if(this.parent_width_&&this.parent_width_!==this.parent_block_.first_row_width)this.relative_position_[0]>this.parent_width_/2&&(this.relative_position_[0]-=this.parent_width_,this.relative_position_[0]+=this.parent_block_.first_row_width);this.parent_width_=this.parent_block_.first_row_width,',
    new:
      '/*k4p-ux:cmtpos*/this.parent_width_=this.parent_block_.first_row_width,',
  },
  {
    // 画板点「完成」保存造型：原逻辑对全部造型逐个算 JS MD5 来
    // 判断"图片变没变"，造型越多越慢（纯 JS MD5 只有 ~1MB/s，67 个造型能卡近 1 秒）。
    // 未编辑的造型 B 就是缓存里的 base64_url 原串，直接比字符串即可（同一引用 O(1)）。
    name: '画板保存造型：未改动造型不再逐个算 JS MD5（改比 base64 字符串）',
    tag: '/*k4p-ux:stylesavemd5*/',
    old: 'if(!g[L]||g[L].base64_md5!==Object(x.a)(B)){e.next=36;break}',
    new: '/*k4p-ux:stylesavemd5*/if(!g[L]||g[L].base64_url!==B){e.next=36;break}',
  },
  {
    // 画板保存时原来无条件给"每个造型"发一条 rotate_center 的文档 op；每条 op 都会触发一次
    // state 全量深合并（lodash mergeWith），造型越多越卡（67 个 = 67 次重合并）。
    // 只把中心和存档里不一样的造型写进去（未变的一个都不发）。
    name: '画板保存造型：旋转中心只写真正变化的造型（不再每个造型发一条 op）',
    tag: '/*k4p-ux:styletc*/',
    old: 'case 73:w.push({id:L,rotate_center:P});case 74:',
    new:
      'case 73:/*k4p-ux:styletc*/var __rc=p[L]&&p[L].rotate_center;' +
      '(!__rc||Math.abs(__rc.x-P.x)>1e-4||Math.abs(__rc.y-P.y)>1e-4)&&w.push({id:L,rotate_center:P});case 74:',
  },
  {
    // 保存收尾的 3 条文档 op（造型顺序 / 角色中心与位置 / 当前造型）原来每次都发，
    // 即使内容一模一样也会各自触发一次文档回调 + 全量状态深合并。没变就跳过。
    name: '画板保存造型：造型顺序 / 角色位置 / 当前造型未变时不再重复写文档',
    tag: '/*k4p-ux:stylesave*/',
    old:
      'Y.a.style.set_style_order(n,h.id),u!==C.b.scene&&Y.a.actor.set_actor_rotate_center(h.id,{x:v,y:y},w),Y.a.style.set_current_style_id(h.id,c),',
    new:
      '/*k4p-ux:stylesave*/(n.length!==f.length||n.some(function(x,i){return x!==f[i]}))&&Y.a.style.set_style_order(n,h.id),' +
      'u!==C.b.scene&&(w.length||Math.abs(h.x-v)>1e-4||Math.abs(h.y-y)>1e-4)&&Y.a.actor.set_actor_rotate_center(h.id,{x:v,y:y},w),' +
      'h.current_style_id!==c&&Y.a.style.set_current_style_id(h.id,c),',
  },
];

function backup(file) {
  const bak = file + '.k4p.bak';
  if (!fs.existsSync(bak)) fs.copyFileSync(file, bak);
}

function patchFile(file, edits) {
  const src = fs.readFileSync(file, 'utf8');
  let out = src;
  const report = [];
  for (const e of edits) {
    if (e.skip) { report.push([e.name, 'skip(未选)']); continue; }
    if (e.already(out)) { report.push([e.name, 'skip(已打)']); continue; }
    const r = e.apply(out);
    if (r === null) { report.push([e.name, 'FAIL(没找到目标)']); continue; }
    out = r;
    report.push([e.name, 'ok']);
  }
  const changed = out !== src;
  if (changed && !opt.check) { backup(file); fs.writeFileSync(file, out); }
  return { report, changed };
}

function restoreFile(file) {
  const bak = file + '.k4p.bak';
  if (!fs.existsSync(bak)) return false;
  fs.copyFileSync(bak, file);
  fs.unlinkSync(bak);
  return true;
}

function main() {
  const root = opt.target;
  if (!fs.existsSync(path.join(root, 'resources', 'app'))) {
    console.error('不是编辑器目录（缺 resources/app）：' + root);
    process.exit(2);
  }
  const bundle = findBundle(root);
  const painterChunks = findPainterChunks(root);
  const html = path.join(root, 'resources', 'app', 'build', 'index.html');
  const mainJs = path.join(root, 'resources', 'app', 'main', 'index.js');
  const perfDst = path.join(root, 'resources', 'app', 'build', 'k4p-perf.js');
  const cullDst = path.join(root, 'resources', 'app', 'build', 'k4p-cull.js');
  const quietDst = path.join(root, 'resources', 'app', 'build', 'k4p-quiet.js');
  const swapDst = path.join(root, 'resources', 'app', 'build', 'k4p-cloudswap.js');
  const srchDst = path.join(root, 'resources', 'app', 'build', 'k4p-search.js');
  const procDst = path.join(root, 'resources', 'app', 'build', 'k4p-proc.js');
  const vselDst = path.join(root, 'resources', 'app', 'build', 'k4p-vsel.js');
  const sbarDst = path.join(root, 'resources', 'app', 'build', 'k4p-sbar.js');
  const loadDst = path.join(root, 'resources', 'app', 'build', 'k4p-load.js');
  const uxDst = path.join(root, 'resources', 'app', 'build', 'k4p-ux.js');

  if (opt.restore) {
    for (const f of [bundle, html, mainJs, ...painterChunks].filter(Boolean)) {
      if (fs.existsSync(f)) console.log('restore ' + path.basename(f) + ' → ' + restoreFile(f));
    }
    if (fs.existsSync(perfDst)) fs.unlinkSync(perfDst);
    if (fs.existsSync(cullDst)) fs.unlinkSync(cullDst);
    if (fs.existsSync(quietDst)) fs.unlinkSync(quietDst);
    if (fs.existsSync(swapDst)) fs.unlinkSync(swapDst);
    if (fs.existsSync(srchDst)) fs.unlinkSync(srchDst);
    if (fs.existsSync(procDst)) fs.unlinkSync(procDst);
    if (fs.existsSync(vselDst)) fs.unlinkSync(vselDst);
    if (fs.existsSync(sbarDst)) fs.unlinkSync(sbarDst);
    if (fs.existsSync(loadDst)) fs.unlinkSync(loadDst);
    if (fs.existsSync(uxDst)) fs.unlinkSync(uxDst);
    return;
  }

  const want = (n) => !opt.steps || opt.steps.includes(n);
  // 播放器同步过来的运行时补丁：按 step 过滤，锚点必须唯一，否则报 FAIL 不改
  const rtEdits = RT_PATCHES.filter((p) => want(p.step)).map((p) => ({
    name: p.name,
    already: (s) => s.includes(p.tag),
    apply: (s) => {
      const n = s.split(p.old).length - 1;
      return n === 1 ? s.replace(p.old, p.new) : null;
    },
  }));
  const srchEdits = SRCH_EDITS.map((p) => ({
    skip: !want('srch'),
    name: p.name,
    already: (s) => s.includes(p.tag),
    apply: (s) => {
      const n = s.split(p.old).length - 1;
      return n === 1 ? s.replace(p.old, p.new) : null;
    },
  }));
  const procEdits = PROC_EDITS.map((p) => ({
    skip: !want('proc'),
    name: p.name,
    already: (s) => s.includes(p.tag),
    apply: (s) => {
      const n = s.split(p.old).length - 1;
      return n === 1 ? s.replace(p.old, p.new) : null;
    },
  }));
  const loadEdits = LOAD_EDITS.map((p) => ({
    skip: !want('load'),
    name: p.name,
    already: (s) => s.includes(p.tag),
    apply: (s) => {
      const n = s.split(p.old).length - 1;
      return n === 1 ? s.replace(p.old, p.new) : null;
    },
  }));
  const vselEdits = VSEL_EDITS.map((p) => ({
    skip: !want('vsel'),
    name: p.name,
    already: (s) => s.includes(p.tag),
    apply: (s) => {
      const n = s.split(p.old).length - 1;
      return n === 1 ? s.replace(p.old, p.new) : null;
    },
  }));
  const uxEdits = UX_EDITS.map((p) => ({
    skip: !want('ux'),
    name: p.name,
    already: (s) => s.includes(p.tag),
    apply: (s) => {
      const n = s.split(p.old).length - 1;
      return n === 1 ? s.replace(p.old, p.new) : null;
    },
  }));
  const b = patchFile(bundle, [
    {
      skip: !want('des'),
      name: 'get_descendants 迭代化',
      already: (s) => s.includes(DES_NEW),
      apply: (s) => (s.includes(DES_OLD) ? s.replace(DES_OLD, DES_NEW) : null),
    },
    {
      skip: !want('sel'),
      name: '切工作区 200ms → 0ms',
      already: (s) => s.includes(SEL_NEW_0),
      apply: (s) => (s.includes(SEL_OLD_200) ? s.replace(SEL_OLD_200, SEL_NEW_0) : null),
    },
    {
      skip: !want('sel'),
      name: '加载失败不再静默',
      already: (s) => s.includes(MARK.sel),
      apply: (s) => (s.includes(SEL_OLD_ERR) ? s.replace(SEL_OLD_ERR, SEL_NEW_ERR) : null),
    },
    {
      skip: !want('mut'),
      name: '撤销栈子树 diff（if 加减层 15.9s → 亚秒）',
      already: (s) => s.includes('/*k4p-mut:'),
      apply: (s) => {
        const i0 = s.indexOf(MUT_HEAD);
        if (i0 < 0) return null;
        const i1 = s.indexOf(MUT_TAIL, i0);
        if (i1 < 0) return null;
        // MUT_TAIL 开头的 } 是原函数体的收尾，MUT_NEW 自带，跳过它
        return s.slice(0, i0) + MUT_NEW + s.slice(i1 + 1);
      },
    },
    {
      skip: !want('pan'),
      name: '平移改走 CSS transform（拖视角不触发 SVG layout）',
      already: (s) => s.includes(PANSURF_NEW),
      apply: (s) => {
        let t = s, n = 0;
        if (t.includes(PAN_OLD)) { t = t.replace(PAN_OLD, PAN_NEW); n++; }
        if (t.includes(PAND_OLD)) { t = t.replace(PAND_OLD, PAND_NEW); n++; }
        if (t.includes(PANS_OLD)) { t = t.replace(PANS_OLD, PANS_NEW); n++; }
        if (t.includes(PANSURF_OLD)) { t = t.replace(PANSURF_OLD, PANSURF_NEW); n++; }
        return n ? t : null;
      },
    },
    {
      skip: !want('guide'),
      name: '浮层拖拽绿线不再按 DPR 缩放（原来只有 80% 缩放对准）',
      already: (s) => s.includes('/*k4p-guide*/'),
      apply: (s) => (s.includes(GETRECT_OLD) ? s.replace(GETRECT_OLD, GETRECT_NEW) : null),
    },
  ].concat(rtEdits, srchEdits, procEdits, vselEdits, loadEdits, uxEdits));

  const painterRep = [];
  if (want('svg')) {
    if (!painterChunks.length) painterRep.push(['造型导出 SVG 根节点', 'FAIL(没找到画板 chunk)']);
    for (const pc of painterChunks) {
      const r = patchFile(pc, [SVG_EDIT]);
      for (const [n, v] of r.report) painterRep.push([n + ' @' + path.basename(pc), v]);
    }
  } else painterRep.push(['造型导出 SVG 根节点', 'skip(未选)']);

  const perfSrc = path.join(__dirname, '..', 'src', 'editor', 'perf.js');
  const cullSrc = path.join(__dirname, '..', 'src', 'editor', 'cull.js');
  const quietSrc = path.join(__dirname, '..', 'src', 'editor', 'quiet.js');
  const swapSrc = path.join(__dirname, '..', 'src', 'editor', 'cloudswap.js');
  const srchSrc = path.join(__dirname, '..', 'src', 'editor', 'search.js');
  if (!opt.check && want('srch')) fs.copyFileSync(srchSrc, srchDst);
  const procSrc = path.join(__dirname, '..', 'src', 'editor', 'proc.js');
  if (!opt.check && want('proc')) fs.copyFileSync(procSrc, procDst);
  const vselSrc = path.join(__dirname, '..', 'src', 'editor', 'vsel.js');
  if (!opt.check && want('vsel')) fs.copyFileSync(vselSrc, vselDst);
  const sbarSrc = path.join(__dirname, '..', 'src', 'editor', 'sbar.js');
  if (!opt.check && want('sbar')) fs.copyFileSync(sbarSrc, sbarDst);
  const loadSrc = path.join(__dirname, '..', 'src', 'editor', 'load.js');
  if (!opt.check && want('load')) fs.copyFileSync(loadSrc, loadDst);
  const uxSrc = path.join(__dirname, '..', 'src', 'editor', 'ux.js');
  if (!opt.check && want('ux')) fs.copyFileSync(uxSrc, uxDst);
  if (!opt.check && want('perf')) fs.copyFileSync(perfSrc, perfDst);
  if (!opt.check && want('cull')) fs.copyFileSync(cullSrc, cullDst);
  if (!opt.check && want('quiet')) fs.copyFileSync(quietSrc, quietDst);
  if (!opt.check && want('swap')) fs.copyFileSync(swapSrc, swapDst);
  const h = patchFile(html, [
    {
      skip: !want('perf'),
      name: 'index.html 注入 k4p-perf.js',
      already: (s) => s.includes(MARK.html),
      apply: (s) => {
        const m = s.match(/<script src="\.\/kitten\.[0-9a-f]+\.js"><\/script>/);
        if (!m) return null;
        return s.replace(m[0], m[0] + '<script src="./k4p-perf.js"></script>');
      },
    },
    {
      skip: !want('cull'),
      name: 'index.html 注入 k4p-cull.js',
      already: (s) => s.includes(MARK.cull),
      apply: (s) => {
        if (s.includes('<script src="./k4p-perf.js"></script>')) {
          return s.replace('<script src="./k4p-perf.js"></script>',
            '<script src="./k4p-perf.js"></script><script src="./k4p-cull.js"></script>');
        }
        const m = s.match(/<script src="\.\/kitten\.[0-9a-f]+\.js"><\/script>/);
        return m ? s.replace(m[0], m[0] + '<script src="./k4p-cull.js"></script>') : null;
      },
    },
    {
      skip: !want('quiet'),
      name: 'index.html 注入 k4p-quiet.js',
      already: (s) => s.includes(MARK.quiet),
      apply: (s) => {
        for (const prev of ['<script src="./k4p-cull.js"></script>', '<script src="./k4p-perf.js"></script>']) {
          if (s.includes(prev)) return s.replace(prev, prev + '<script src="./k4p-quiet.js"></script>');
        }
        const m = s.match(/<script src="\.\/kitten\.[0-9a-f]+\.js"><\/script>/);
        return m ? s.replace(m[0], m[0] + '<script src="./k4p-quiet.js"></script>') : null;
      },
    },
    {
      skip: !want('swap'),
      name: 'index.html 注入 k4p-cloudswap.js（以本地作品替换云端）',
      already: (s) => s.includes(MARK.swap),
      apply: (s) => {
        for (const prev of [
          '<script src="./k4p-quiet.js"></script>',
          '<script src="./k4p-cull.js"></script>',
          '<script src="./k4p-perf.js"></script>',
        ]) {
          if (s.includes(prev)) return s.replace(prev, prev + '<script src="./k4p-cloudswap.js"></script>');
        }
        const m = s.match(/<script src="\.\/kitten\.[0-9a-f]+\.js"><\/script>/);
        return m ? s.replace(m[0], m[0] + '<script src="./k4p-cloudswap.js"></script>') : null;
      },
    },
    {
      skip: !want('srch'),
      name: 'index.html 注入 k4p-search.js（搜索索引增量更新）',
      already: (s) => s.includes(MARK.srch),
      apply: (s) => {
        for (const prev of [
          '<script src="./k4p-cloudswap.js"></script>',
          '<script src="./k4p-quiet.js"></script>',
          '<script src="./k4p-cull.js"></script>',
          '<script src="./k4p-perf.js"></script>',
        ]) {
          if (s.includes(prev)) return s.replace(prev, prev + '<script src="./k4p-search.js"></script>');
        }
        const m = s.match(/<script src="\.\/kitten\.[0-9a-f]+\.js"><\/script>/);
        return m ? s.replace(m[0], m[0] + '<script src="./k4p-search.js"></script>') : null;
      },
    },
    {
      skip: !want('proc'),
      name: 'index.html 注入 k4p-proc.js（自定义积木栏拼音排序 + 搜索栏）',
      already: (s) => s.includes(MARK.proc),
      apply: (s) => {
        for (const prev of [
          '<script src="./k4p-search.js"></script>',
          '<script src="./k4p-cloudswap.js"></script>',
          '<script src="./k4p-quiet.js"></script>',
          '<script src="./k4p-cull.js"></script>',
          '<script src="./k4p-perf.js"></script>',
        ]) {
          if (s.includes(prev)) return s.replace(prev, prev + '<script src="./k4p-proc.js"></script>');
        }
        const m = s.match(/<script src="\.\/kitten\.[0-9a-f]+\.js"><\/script>/);
        return m ? s.replace(m[0], m[0] + '<script src="./k4p-proc.js"></script>') : null;
      },
    },
    {
      skip: !want('vsel'),
      name: 'index.html 注入 k4p-vsel.js（变量/列表下拉搜索）',
      already: (s) => s.includes(MARK.vsel),
      apply: (s) => {
        for (const prev of [
          '<script src="./k4p-proc.js"></script>',
          '<script src="./k4p-search.js"></script>',
          '<script src="./k4p-cloudswap.js"></script>',
          '<script src="./k4p-quiet.js"></script>',
          '<script src="./k4p-cull.js"></script>',
          '<script src="./k4p-perf.js"></script>',
        ]) {
          if (s.includes(prev)) return s.replace(prev, prev + '<script src="./k4p-vsel.js"></script>');
        }
        const m = s.match(/<script src="\.\/kitten\.[0-9a-f]+\.js"><\/script>/);
        return m ? s.replace(m[0], m[0] + '<script src="./k4p-vsel.js"></script>') : null;
      },
    },
    {
      skip: !want('sbar'),
      name: 'index.html 注入 k4p-sbar.js（滚动条热区扩展到屏幕边缘）',
      already: (s) => s.includes(MARK.sbar),
      apply: (s) => {
        for (const prev of [
          '<script src="./k4p-vsel.js"></script>',
          '<script src="./k4p-proc.js"></script>',
          '<script src="./k4p-search.js"></script>',
          '<script src="./k4p-cloudswap.js"></script>',
          '<script src="./k4p-quiet.js"></script>',
          '<script src="./k4p-cull.js"></script>',
          '<script src="./k4p-perf.js"></script>',
        ]) {
          if (s.includes(prev)) return s.replace(prev, prev + '<script src="./k4p-sbar.js"></script>');
        }
        const m = s.match(/<script src="\.\/kitten\.[0-9a-f]+\.js"><\/script>/);
        return m ? s.replace(m[0], m[0] + '<script src="./k4p-sbar.js"></script>') : null;
      },
    },
    {
      skip: !want('load'),
      name: 'index.html 注入 k4p-load.js（预载加速开关与计数）',
      already: (s) => s.includes(MARK.load),
      apply: (s) => {
        for (const prev of [
          '<script src="./k4p-sbar.js"></script>',
          '<script src="./k4p-vsel.js"></script>',
          '<script src="./k4p-proc.js"></script>',
          '<script src="./k4p-search.js"></script>',
          '<script src="./k4p-cloudswap.js"></script>',
          '<script src="./k4p-quiet.js"></script>',
          '<script src="./k4p-cull.js"></script>',
          '<script src="./k4p-perf.js"></script>',
        ]) {
          if (s.includes(prev)) return s.replace(prev, prev + '<script src="./k4p-load.js"></script>');
        }
        const m = s.match(/<script src="\.\/kitten\.[0-9a-f]+\.js"><\/script>/);
        return m ? s.replace(m[0], m[0] + '<script src="./k4p-load.js"></script>') : null;
      },
    },
    {
      skip: !want('ux'),
      name: 'index.html 注入 k4p-ux.js（滚轮惯性 / 积木栏命中区 / 搜索跳转）',
      already: (s) => s.includes(MARK.ux),
      apply: (s) => {
        for (const prev of [
          '<script src="./k4p-load.js"></script>',
          '<script src="./k4p-sbar.js"></script>',
          '<script src="./k4p-vsel.js"></script>',
          '<script src="./k4p-proc.js"></script>',
          '<script src="./k4p-search.js"></script>',
          '<script src="./k4p-cloudswap.js"></script>',
          '<script src="./k4p-quiet.js"></script>',
          '<script src="./k4p-cull.js"></script>',
          '<script src="./k4p-perf.js"></script>',
        ]) {
          if (s.includes(prev)) return s.replace(prev, prev + '<script src="./k4p-ux.js"></script>');
        }
        const m = s.match(/<script src="\.\/kitten\.[0-9a-f]+\.js"><\/script>/);
        return m ? s.replace(m[0], m[0] + '<script src="./k4p-ux.js"></script>') : null;
      },
    },
  ]);

  const mainSrc = fs.readFileSync(mainJs, 'utf8');
  let mainOut = mainSrc;
  const mainRep = [];
  if (want('main') && !mainOut.includes(MARK.main)) {
    mainOut = MAIN_BOOT + mainOut;
    mainRep.push('启动开关 ok');
  } else mainRep.push('启动开关 ' + (want('main') ? 'skip(已打)' : 'skip(未选)'));
  if ((want('main') || want('zoom')) && !mainOut.includes('/* k4p-zoom')) {
    // 放在 bootstrap 之后（两者都是顶层 IIFE，先后无关，只为文件好读）
    const nl = mainOut.indexOf('\n', mainOut.indexOf('})();'));
    const at = mainOut.startsWith('/* k4p-perf-bootstrap') && nl > 0 ? nl + 1 : 0;
    mainOut = mainOut.slice(0, at) + MAIN_ZOOM + mainOut.slice(at);
    mainRep.push('整页缩放 ok');
  } else mainRep.push('整页缩放 ' + (want('main') || want('zoom') ? 'skip(已打)' : 'skip(未选)'));
  if (want('thr') && !mainOut.includes(MAIN_THROTTLE.tag)) {
    if (mainOut.includes(MAIN_THROTTLE.old)) {
      mainOut = mainOut.replace(MAIN_THROTTLE.old, MAIN_THROTTLE.new);
      mainRep.push(MAIN_THROTTLE.name + ' ok');
    } else mainRep.push(MAIN_THROTTLE.name + ' FAIL(没找到目标)');
  } else mainRep.push(MAIN_THROTTLE.name + ' ' + (want('thr') ? 'skip(已打)' : 'skip(未选)'));
  if (want('main') && !mainOut.includes(MAIN_MINIMIZE.tag)) {
    if (mainOut.includes(MAIN_MINIMIZE.old)) {
      mainOut = mainOut.replace(MAIN_MINIMIZE.old, MAIN_MINIMIZE.new);
      mainRep.push(MAIN_MINIMIZE.name + ' ok');
    } else mainRep.push(MAIN_MINIMIZE.name + ' FAIL(没找到目标)');
  } else mainRep.push(MAIN_MINIMIZE.name + ' ' + (want('main') ? 'skip(已打)' : 'skip(未选)'));
  if (mainOut !== mainSrc && !opt.check) { backup(mainJs); fs.writeFileSync(mainJs, mainOut); }

  console.log('目标：' + root);
  for (const [n, r] of b.report) console.log('  bundle  ' + n + ' → ' + r);
  for (const [n, r] of painterRep) console.log('  painter ' + n + ' → ' + r);
  for (const [n, r] of h.report) console.log('  html    ' + n + ' → ' + r);
  for (const r of mainRep) console.log('  main    ' + r);
  console.log(opt.check ? '(只检查，未写入)' : '完成');
}

module.exports = { PAN_OLD, PAN_NEW, PAND_OLD, PAND_NEW, PANS_OLD, PANS_NEW };

if (require.main === module) main();
