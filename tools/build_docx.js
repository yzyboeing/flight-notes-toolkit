/*  build_docx.js —— markdown 源 → 带目录的 A4 横版 Word
 *  用法：node build_docx.js <input.md> [output.docx]
 *  支持：# / ## / ### 标题、段落、- 项目符号、1. 编号、表格、```代码块```、> 引用、**加粗**、`代码`
 *  目录按大纲自行生成（PAGEREF 域），打开文档后全选按 F9 或「更新域」刷新页码。
 */
const {
  Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, TableOfContents,
  WidthType, ShadingType, BorderStyle, AlignmentType, VerticalAlign, HeadingLevel,
  PageBreak, ImageRun, Footer, Header, SimpleField, TabStopType, SectionType, PageNumber, PageOrientation, Bookmark, PageReference, InternalHyperlink, TableLayoutType, LeaderType, TableBorders, UnderlineType
} = require('docx');
/* SD-218（2026-10-21）：记下每段的选项，表格需要整表移到下一页时，回溯它前面「与下段同页」的标题 / 说明串，在串首加段前分页 */
const PARA_OPTS = new WeakMap(), BRK_TABLES = new WeakSet();
const _ParagraphBase = Paragraph;
const ParagraphX = class extends _ParagraphBase { constructor(o) { super(o); if (o && typeof o === 'object') PARA_OPTS.set(this, o); } };
const fs = require('fs');

const SRC = process.argv[2] || 'flight_theory_notes_prompt_v5.md';
const OUT = process.argv[3] || 'prompt.docx';
/* 表格排版导出（2026-10-16）：TBL_DUMP=1 → 写到输出文件旁 tbl_dump_<名>.jsonl（每次运行覆盖，fit_fix 多遍时留下最后一遍） */
const TBL_DUMP_F = process.env.TBL_DUMP ? require('path').join(require('path').dirname(OUT), 'tbl_dump_' + require('path').basename(OUT).replace(/\.docx$/, '') + '.jsonl') : '';
if (TBL_DUMP_F) require('fs').writeFileSync(TBL_DUMP_F, '');
/* App 直渲导出（2026-10-30，学习笔记 App）：DOC_DUMP_CELLS=<jsonl> → 每张表一行，逐格、逐段写出生成器已算好的排版决定
   （条目号 k、对齐、前缀「•」/「–」、加粗、引导语、缩进类型、段文字 HTML），供 study.py 直渲照着排；该模式不打包 Word。不改其它任何行为。 */
const CELL_DUMP_F = process.env.DOC_DUMP_CELLS || '';
const BLK_TI = new Map(); let TBL_META = null;   // DOC_DUMP_CELLS：每条目内表序；表外前提 / 注（before / after）与表中拆点（splitAt），由 htmlTable 设、htmlTableCore 写出
if (CELL_DUMP_F) require('fs').writeFileSync(CELL_DUMP_F, '');
let CUR_BLK = null;
/* DOC_DUMP_CELLS 表外块（2026-10-30 晚，App 直渲表外正文沿用生成器）：条目内表格以外的每个段落各写一行 {blk: 1, k, seq, type, html, lead?, label?}，
   type = note / exp / diff / warn / src / xref / quote / bullet / numbered / sub / para；html 是生成器排版用的那一行（注已按第 2810 行去重）；
   lead = 表外独立引导语（LONE_LEAD：深蓝加粗）；label = 注 / 解释 / 公司差异 / 警告的加粗标签。速查区（COMPACT）与条目外（节首说明等）不写。 */
let BLK_OPEN = false; const BLK_SEQ = new Map();
const dumpBlk = (type, html, o = {}) => { if (!CELL_DUMP_F || COMPACT || !BLK_OPEN || !CUR_BLK) return;
  const bm = String(CUR_BLK).match(/^BLK_(\d+)_(\d+)_N(\d+)$/), kk = bm ? bm[1] + '.' + bm[2] + ' ' + bm[3] : CUR_BLK, seq = BLK_SEQ.get(kk) || 0; BLK_SEQ.set(kk, seq + 1);
  require('fs').appendFileSync(CELL_DUMP_F, JSON.stringify(Object.assign({ blk: 1, k: kk, seq, type, html: String(html).trim() }, o)) + '\n'); };

// 字体：LibreOffice 导出 PDF 时，苹方 / Helvetica Neue 的粗体和数学符号会被拆成多种替代字体。
// SD-107（2026-10-01 用户看样张选第三种）：正文思源宋体 Medium，粗体用同字族 Bold（见 BOLDF）；覆盖中英文、数学符号与 ①～⑳。
// 字体文件装在 ~/Library/Fonts，转 PDF 时 sync.sh / fit_fix.py 会复制进 LibreOffice 的 profile（LibreOffice 不读系统字体目录）。历史：SD-76 宋体 → SD-105 黑体 → SD-107 思源宋体。
const MAIN = process.env.DOC_FONT || 'Source Han Serif CN Medium',
      CN   = process.env.DOC_FONT_CN   || MAIN,
      EN   = process.env.DOC_FONT_EN   || MAIN,
      MONO = process.env.DOC_FONT_MONO || 'Menlo';
const FF = { ascii: EN, hAnsi: EN, eastAsia: CN, cs: EN };
const FF_CN = { ascii: CN, hAnsi: CN, eastAsia: CN, cs: CN };
const CIRC2 = process.env.DOC_FONT_CIRC || MAIN;   // 思源宋体自带 ⑪～⑳；黑体时期曾借宋体字形
const BOLDF = process.env.DOC_FONT_BOLD !== undefined ? process.env.DOC_FONT_BOLD : (MAIN === 'Source Han Serif CN Medium' ? 'Source Han Serif CN' : '');
const FF_CIRC = { ascii: CIRC2, hAnsi: CIRC2, eastAsia: CIRC2, cs: CIRC2 };
const DOT_CHAR = process.env.DOC_DOT_CHAR || '●', DOT_SCALE = +(process.env.DOC_DOT_SCALE || 0.32), DOT_RAISE = +(process.env.DOC_DOT_RAISE || 0.13), DOT_GAP = +(process.env.DOC_DOT_GAP || 40), DOT_COLOR = process.env.DOC_DOT_COLOR || '595959';   // 用户 2026-10-03 选 B：0.32 倍、50% 灰、上提 0.13   // DOT_COLOR：圆点颜色（空＝随文字色）   // 2026-10-01 用户选 6 号：0.38 号、上提、2pt 间距   // 分条圆点：字符 / 相对字号 / 上提（比选用）
const DOT_BIG = (process.env.DOC_DOT || (MAIN.startsWith('Source Han') ? 'big' : 'plain')) === 'big';
const FF_MONO = { ascii: MONO, hAnsi: MONO, eastAsia: CN, cs: MONO };
/* 2026-10-12 用户「帮我重新设计排版颜色和字体搭配」：DOC_FONT_HEAD＝标题字体（章 / 节 / 条目标题、章序号、主题目录标题与段名）；
   未设置＝与正文同字体。经典中文技术书式样：黑体标题 + 宋体正文。表头格仍用正文字体加粗。 */
const HEADF = process.env.DOC_FONT_HEAD || '';
const FF_HEAD = HEADF ? { ascii: HEADF, hAnsi: HEADF, eastAsia: HEADF, cs: HEADF } : FF;
/* SD-96 页眉「左章名、右节名」：页眉用 STYLEREF 引用字符样式 HdrChap（章名、前言、总目录）与 HdrSec（节名 / 速查块名）。
   章标题、前言、总目录、单册目录页各带一个零宽的 HdrSec 空标记，让这些页的节名为空，而不是沿用上一章最后一节。 */
const SECMARK = () => new TextRun({ text: '\u200B', style: 'HdrSec' });
/* DOC_PALETTE：整体配色方案比选（2026-09-29）。未设置＝现行方案。
   key＝数值字色，keyBg＝数值底色（荧光笔），note/noteBar＝注解条底色/竖条，warn＝警示条底色，hdr＝表头底，alt＝斑马纹，tail＝表后「注：」行底色 */
const PALETTES = {
  hl:   { key: '000000', keyBg: 'FFEB9C', note: 'F3F3F3', noteBar: '808080', warn: 'FDECEA', hdr: 'E7E6E6', alt: 'FAFAFA', tail: '' },
  blue: { key: '0B5CAD', keyBg: '',       note: 'EEF4FB', noteBar: '0B5CAD', warn: 'FDECEA', hdr: 'DCE6F1', alt: 'F7F9FC', tail: '' },
  teal: { key: '00806A', keyBg: 'E3F4EF', note: 'F1F7F5', noteBar: '00806A', warn: 'FDECEA', hdr: 'E4EDEA', alt: 'F8FBFA', tail: '' },
};
/* SD-68（2026-09-29 用户选 B）：默认配色＝亮蓝统一方案。
   DOC_PALETTE=green 可回到 SD-65 墨绿方案；hl / teal 为比选留档。 */
PALETTES.green = { key: '1B6B4C', keyBg: '', note: 'EAF1F8', noteBar: '2E74B5', warn: 'FDECEA', hdr: 'EBEBEB', alt: 'F7F7F7', tail: '' };
/* 2026-10-12 用户：「我想把整笔记的底色改一下，不要淡蓝色」——比选方案（数值红 / 蓝字色不变，只换底色、注解竖条、章序号、整格高亮）：
   gray＝中性灰，beige＝暖米色，sage＝淡豆绿，white＝纯白（表头、注解条不铺底色，只留竖条） */
PALETTES.gray  = { key: '0B5CAD', keyBg: '', note: 'F2F2F2', noteBar: '7F7F7F', warn: 'FDECEA', hdr: 'E6E6E6', alt: 'FAFAFA', hlb: 'E6E6E6', chap: 'D0D0D0', tail: '' };
PALETTES.beige = { key: '0B5CAD', keyBg: '', note: 'F7F1E6', noteBar: 'A2805A', warn: 'FDECEA', hdr: 'ECE2D0', alt: 'FCF9F3', hlb: 'ECE2D0', chap: 'E0D0B4', tail: '' };
PALETTES.sage  = { key: '0B5CAD', keyBg: '', note: 'EDF5EE', noteBar: '5E8C61', warn: 'FDECEA', hdr: 'DCEADD', alt: 'F7FBF7', hlb: 'DCEADD', chap: 'C5DBC7', tail: '' };
PALETTES.white = { key: '0B5CAD', keyBg: '', note: 'FFFFFF', noteBar: '7F7F7F', warn: 'FDECEA', hdr: 'FFFFFF', alt: 'FFFFFF', hlb: 'F2F2F2', chap: 'D0D0D0', tail: '' };
/* SD-209（2026-10-19）：黑灰方案 mono 做了 6 页对比样例后用户决定「排版颜色还是用现行的」——默认仍为 blue；mono 保留作备选（DOC_PALETTE=mono：
   底色全灰阶、引导语 / 表前小标题 / 表内父项黑色加粗（lead）、次级线条深灰（ink2），只留红蓝两种语义色）。 */
PALETTES.mono  = { key: '0B5CAD', keyBg: '', note: 'F2F2F2', noteBar: '7F7F7F', warn: 'FDECEA', hdr: 'E6E6E6', alt: 'FAFAFA', hlb: 'E6E6E6', chap: 'D0D0D0', tail: '', lead: '000000', ink2: '404040' };
const PAL = PALETTES[process.env.DOC_PALETTE || 'blue'] || PALETTES.blue;
const GRAY = '595959', LINE = 'BFBFBF', ALT = PAL.alt || 'F7F7F7', CODE = 'F2F2F2';
const RED = 'C00000';
const LEAD_OLD = process.env.DOC_LEAD === 'old';
const SUB_IND = (mk) => LEAD_OLD ? 0 : (mk.startsWith('\uE002') || mk === '\uE005') ? 315 : 0;   // SD-180：分项 / 引导语下编号步骤缩进一级（9pt 汉字 180 × 1.75），宽度预估同步计入   // SD-180：退回旧父子项样式（父项「•」、子项不缩进）
/* ---------- 彩色版配色（2026-09-29 用户：整本按彩色设计）----------
   只用三个色相，各自含义固定，避免「五颜六色但看不出层级」：
     红  C00000  限制值、禁令、必须句（正文强调色，仅此一处用红）
     蓝  1F4E79 / 2E74B5  结构色：标题、分隔线、注解条（不表示危险，只表示层级）
     琥珀 BF8F00  前提 / 适用条件（提醒「先看条件再看结论」）
   底色一律取同色相的最浅一档，打印不糊、iPad 上长时间看不刺眼。 */
const INK   = '1F4E79',            // 标题与粗分隔线（深蓝）
      INK2  = PAL.ink2 || '2E74B5',            // 次级线条、注解竖条（中蓝；mono 方案深灰）
      LEAD_C = PAL.lead || INK,       // SD-180 引导语 / 父项 / 表前小标题的字色（mono 方案黑）
      HDR   = PAL.hdr || 'EBEBEB',            // 表头底（中性灰，结构不占色相）
      NOTE_BG = PAL.note || 'EAF1F8',          // 注 / 补充说明底
      PRIORITY_BG = 'FFF2CC',                  // 最高优先级整行 / 整项底色（浅黄）
      PRE_BG  = 'FBF2E3',          // 前提 / 适用条件底
      PRE_BAR = 'BF8F00',          // 前提竖条（琥珀）
      PRIORITY_BAR = 'BF8F00';     // 最高优先级竖条（深黄）
const PREMISE = NOTE_BG;   /* SD-64：注解条由三色收敛为两色，前提条并入注解蓝 */
/* 印刷选项（2026-09-29 用户：黑白双面印刷）
   DOC_BW=1：黑白印刷——限制值由红色改为黑色加粗 + 下划线，警告条改黑色（红色在黑白印刷中与黑色几乎无法区分）
   DOC_DUPLEX=1：双面印刷——镜像页边距（内侧加宽装订）、奇偶页页眉页脚左右对调（页码在外侧）、封面与每章从右页（奇数页）开始 */
const BW = process.env.DOC_BW === '1';
const DUPLEX = process.env.DOC_DUPLEX === '1';
/* 黑白印刷时所有底色回落为灰阶，线条回落为黑 / 深灰 */
const C = (color, bw) => (BW ? bw : color);
const HDR_F = C(HDR, 'D9D9D9'), NOTE_F = C(NOTE_BG, 'FFFFFF'), PRIORITY_F = C(PRIORITY_BG, 'EDEDED'), PRE_F = C(NOTE_BG, 'EDEDED');
const NOTE_BAR = C(PAL.noteBar || INK2, GRAY), PRE_BAR_C = C(PAL.noteBar || INK2, GRAY), PRIORITY_BAR_C = C(PRIORITY_BAR, '000000');
/* SD-63「颜色让给内容」：标题与线条一律黑 / 深灰，层级靠字号、字重、线条、缩进表达；
   蓝 INK 专门留给「要记的数值」（行内 <b>），红留给限制与禁令（<em>）。 */
const H1_C = '000000', H2_C = '000000', H3_C = '000000';
const H1_LINE = '000000', H2_LINE = '404040', H3_BAR = C('595959', '404040');
/* SD-65 数值强调色＝墨绿 1B6B4C（2026-09-29 用户选定）。
   深蓝 1F4E79 在正文字号下与黑太接近；橙与红在同页并存时几乎分不开，会稀释红色的警示作用。
   墨绿与黑、红、链接蓝三者都分得开，形成四路分工：黑＝正文、红＝禁令、绿＝数值、蓝＝可点击。
   可用 DOC_KEYCOLOR 覆盖；黑白版回落为黑体加粗。 */
const KEY = '1B6B4C';
const KEY_C = C(process.env.DOC_KEYCOLOR || PAL.key || KEY, '000000');
const KEY_BG = process.env.DOC_KEYBG || PAL.keyBg || '';   // 数值强调的底色（荧光笔式），默认无
/* 2026-09-30 用户：页边距再小一点，让表格不那么拥挤——左右上下 720 DXA（12.7mm），页眉页脚距页边 360（双面仍内宽外窄） */
const M_IN = DUPLEX ? 1000 : 720, M_OUT = DUPLEX ? 620 : 720;   // 内侧 / 外侧页边距（DXA）
const M_TOP = 720, M_BOT = 720, M_HDR = 360, M_FTR = 360;
const HIDE_TBD = process.env.SHOW_TBD !== '1';   // 成品默认不显示〔待补来源〕（用户要求：表格与正文内不标来源）
// DOC_PORTRAIT=1：竖版 A4（iPad 阅读版）；默认横版
const PORTRAIT = process.env.DOC_PORTRAIT === '1';
/* DOC_SINGLE=1：单册（单章成书，如「理论基础知识速查」）——封面重排、章首页改为纯目录页 */
const SINGLE = process.env.DOC_SINGLE === '1';
const PAGE_W = PORTRAIT ? 11906 : 16838, PAGE_HT = PORTRAIT ? 16838 : 11906;
/* 序号表的首列（SD-90 / SD-102 / SD-140）：①～⑳、1～99（可带「.」「、」）、条款号 (a) /（1）/ a. / a)（2026-10-05 用户，3.6 B-3 / B-4「条款」列） */
const SERIAL_RE = /^\s*([\u2460-\u2473]|\d{1,2}[.、]?|[（(]\s*(\d{1,2}|[a-zA-Z])\s*[)）]|[a-zA-Z][.、)）])\s*$/;
/* 首列「① 加标签文字」（如「① 防止低压灯亮引发中断起飞」）也按序号表处理：其余列去点、靠左（2026-10-06 用户） */
const SERIAL_LABEL_RE = /^\s*[\u2460-\u2473]\s*\S/;
/* 首列是从 1 开始的连续编号（①②③ / 1 2 3 / (a)(b)(c)）才算序号表——「10、15、25」这类襟翼位置、数值不算（2026-10-05，1.8 A-7） */
const serialVal = (t) => { t = String(t).replace(/[\s（()）.、]/g, '');
  if (/^[\u2460-\u2473]$/.test(t)) return t.charCodeAt(0) - 0x245F;
  if (/^\d{1,2}$/.test(t)) return +t;
  if (/^[a-zA-Z]$/.test(t)) return t.toLowerCase().charCodeAt(0) - 96;
  return NaN; };
/* 序号列不一定在首列（2026-10-06 用户，2.3 B-1「类别｜序号｜条件」：「前面加了圆圈数字序号的，后面的长句前面不加小圆点」）：
   从左往右找第一列「从 1 开始的连续编号」，返回列号（没有返回 -1）；序号列右边的列按序号表处理（不加点、靠左），左边的列（如类别）不动 */
function serialColOf(parsed, startCol) {
  const nc = Math.max(0, ...startCol.map(r => (r || []).length ? Math.max(...r) + 1 : 0));
  const hr = parsed.findIndex(r => r.cls.includes('hdr'));
  const hText = (col) => { if (hr < 0) return ''; const k = startCol[hr].indexOf(col); return k < 0 ? '' : unesc(String(parsed[hr].cells[k].text).replace(/<[^>]+>/g, '')).trim(); };
  for (let col = 0; col < Math.min(nc, 3); col++)   // 非首列只认表头为「序号 / # / 编号 / 步骤 / 条款」的列（防数值列 1、2、3 误判）
    if ((col === 0 || /^(序号|#|编号|步骤|条款)$/.test(hText(col))) && serialAt(parsed, startCol, col))
      /* SD-207 方案 A（2026-10-17 用户，速查 258 / 进近 RNP 来源 / 284）：序号表规则（其余列靠左、不加「•」）只用于「序号 + 一列内容」；
         序号列右边有两列以上内容的表，序号列只是编号，其余列按普通列规则（短名称居中、说明句靠左加点、父子关系按父子规范）。DOC_SERIAL_OLD=1 退回 */
      return (process.env.DOC_SERIAL_OLD || nc - col - 1 <= 1) ? col : -1;
  return -1;
}
function serialTable(parsed, startCol) { return serialColOf(parsed, startCol) >= 0; }
function serialAt(parsed, startCol, COL) {
  const vals = [];
  for (let ri = 0; ri < parsed.length; ri++) { const r = parsed[ri]; if (/hdr|note|premise|warn/.test(r.cls)) continue;
    const c0 = r.cells.find((c, k) => startCol[ri][k] === COL && c.colspan === 1); if (!c0) { if (COL > 0) vals.push(NaN); continue; }
    const t = unesc(String(c0.text).replace(/<[^>]+>/g, '')).trim();
    vals.push(SERIAL_RE.test(t) ? serialVal(t) : SERIAL_LABEL_RE.test(t) ? t.trim().charCodeAt(0) - 0x245F : NaN); }
  /* 末尾允许 1～2 行非编号的补充行（如 4.6 「①～⑦ + 特殊情况」，2026-10-05），前面须是从 1 开始、至少 3 行的连续编号 */
  let n = vals.length; while (n > 0 && Number.isNaN(vals[n - 1]) && vals.length - n < 2) n--;
  const head = vals.slice(0, n), tailN = vals.length - n;
  return head.length >= (tailN ? 3 : 2) && head.every((v, i) => v === i + 1);
}
let TOTAL = PAGE_W - M_IN - M_OUT;   // 表格最大宽度＝版心宽度，随页边距自适应（2026-09-30 用户）
const SC = (w) => Math.round(w * TOTAL / 14400);

/* ---------- 行内解析：**bold** `code` <em>红</em> <strong>粗</strong> ---------- */
const unesc = (t) => t.replace(/&lt;/g,'<').replace(/&gt;/g,'>')
  .replace(/&nbsp;/g,' ').replace(/&quot;/g,'"').replace(/&amp;/g,'&');
/* SD-137：「详见」双链在 Word / PDF 里做成内部超链接，跳到该节书签（SEC_x_y）；目标节不在本书时退回普通文字 */
const KNOWN_BM = new Set(); let IN_LINK = false;
function runs(text, o = {}) {
  text = unesc(text);
  const out = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`|<r>[\s\S]*?<\/r>|<k>[\s\S]*?<\/k>|<a href="[^"]+">[\s\S]*?<\/a>|<em>[\s\S]*?<\/em>|<strong>[\s\S]*?<\/strong>|<b>[\s\S]*?<\/b>|<small>[\s\S]*?<\/small>|〔待补来源〕|<br\s*\/?>)/g;
  let last = 0, m;
  const push = (t, kind) => {
    if (!t) return;
    /* 圈码 ①–⑳ 用中文字体排（西文字体没有这些字形，回退字体常没有粗体，导致首列序号不加粗） */
    /* SD-105：黑体 Heiti SC 只有 ①～⑩；⑪～⑳ 单独成段，借用 Songti SC 的圈码字形（本机 LibreOffice 只认得宋体 / 黑体两族，Hiragino、Arial Unicode 都会回退成 Libertine） */
    if (kind !== 'code' && /[\u2460-\u2473]/.test(t) && !/^([\u2460-\u2469]+|[\u246A-\u2473]+)$/.test(t)) {
      t.split(/([\u2460-\u2469]+|[\u246A-\u2473]+)/).forEach(seg => push(seg, kind)); return;
    }
    const circ = /^[\u2460-\u2473]+$/.test(t);
    if (kind === 'red' && o.noRed) kind = 'bold';
    const grayK = /^gray/.test(kind || '');
    /* 比较符 / 「约」与后面的数值之间用不换行空格，避免「<」在行尾、数值折到下一行 */
    t = t.replace(/【[^】]*】/g, m0 => m0.replace(/ /g, '\u00A0')).replace(/(\d{1,2}:\d{2}) ([—–-]) (\d{1,2}:\d{2})/g, '$1\u00A0$2\u00A0$3').replace(/(\d{1,2}:\d{2}) ?～ ?(\d{1,2}:\d{2})/g, '$1⁠～⁠$2');
    t = t.replace(/([<>≤≥=＜＞≈约±]) (?=[\d−\-+.])/g, '$1\u00A0').replace(/(\d) (?=(kg|ft|kt|nm|NM|m|km|psi|psid|fpm|min|s|h|%|°|℃)(?![A-Za-z]))/g, '$1\u00A0');
    t = t.replace(/以(?=[上下内外])/g, '以\u2060');   // 避免「以上 / 以下 / 以内 / 以外」在单元格行尾拆成孤字
    /* SD-95（2026-09-30 用户选 C）：【737-NG】【737-8】等机型标签是「适用范围」这类辅助信息，排成深灰 505050、粗体、比所在文字小一号，
       让正文保持主角；不加底色或框（试过浅灰底、细框、黑粗、斜体、再小半号，均不采用）。字号保底 8pt（SD-35⑥），文字不变。 */
    if (kind !== 'code' && /【[^】]*737[^】]*】/.test(t) && !/^【[^】]*737[^】]*】$/.test(t)) {
      t.split(/(【[^】]*737[^】]*】)/).forEach(seg => push(seg, kind)); return;
    }
    /* SD-107：思源宋体的「•」字形偏小，分条圆点改排实心圆「●」、约半号、略上提，观感与原宋体的「•」一致 */
    if (kind !== 'code' && kind !== 'dot' && DOT_BIG && /^• /.test(t)) { push('●', 'dot'); push(t.slice(1), kind); return; }
    if (kind === 'dot') { const sz = o.size || 20; out.push(new TextRun({ text: DOT_CHAR, font: FF, size: Math.max(6, Math.round(sz * DOT_SCALE)), position: String(Math.round(sz * DOT_RAISE)), ...(DOT_GAP ? { characterSpacing: DOT_GAP } : {}), color: DOT_COLOR || o.color || '000000' })); return; }
    const tag = kind !== 'code' && /^【[^】]*737[^】]*】$/.test(t);
    out.push(new TextRun({
      text: t,
      font: kind === 'code' ? FF_MONO : (circ && /[\u246A-\u2473]/.test(t)) ? FF_CIRC : circ ? FF_CN : FF,
      size: grayK && !o.inTable ? (o.size || 20) - 2 : (o.size || 20),
      bold: kind === 'bold' || kind === 'red' || kind === 'key' || kind === 'graybold' || o.bold,
      underline: ((BW && kind === 'red' && !o.noRed) || IN_LINK) ? {} : undefined,
      ...(kind === 'key' && KEY_BG && !BW ? { shading: { type: ShadingType.CLEAR, color: 'auto', fill: KEY_BG } } : {}),
      color: (kind === 'red' && !o.noRed) || kind === 'redn' ? (BW ? '000000' : RED) : (kind === 'key' || kind === 'keyn' ? KEY_C : (kind === 'code' ? '9C2A00' : (grayK ? (o.inTable ? '4A4A4A' : GRAY) : (o.color || '000000')))),
      ...(o.cs ? { characterSpacing: o.cs } : {}),
      ...(tag ? { bold: true, color: '505050', size: Math.max(16, (grayK && !o.inTable ? (o.size || 20) - 2 : (o.size || 20)) - 2) } : {})
    }));
  };
  /* 嵌套标记：<em> 与 <strong> 可互相嵌套，红色优先（红色本身已是粗体） */
  const walk = (s, kind) => {
    const r = /(\*\*[^*]+\*\*|`[^`]+`|<r>[\s\S]*?<\/r>|<k>[\s\S]*?<\/k>|<a href="[^"]+">[\s\S]*?<\/a>|<em>[\s\S]*?<\/em>|<strong>[\s\S]*?<\/strong>|<b>[\s\S]*?<\/b>|<small>[\s\S]*?<\/small>|〔待补来源〕|<br\s*\/?>)/g;
    let l = 0, mm;
    while ((mm = r.exec(s)) !== null) {
      push(s.slice(l, mm.index), kind);
      const tk = mm[0];
      if (tk.startsWith('**')) walk(tk.slice(2, -2), kind === 'red' ? 'red' : (/^gray/.test(kind || '') ? 'graybold' : 'bold'));
      else if (tk.startsWith('`')) push(tk.slice(1, -1), 'code');
      else if (tk.startsWith('<a ')) {
        const href = (tk.match(/href="([^"]+)"/) || [])[1], inner = tk.replace(/^<a[^>]*>/, '').replace(/<\/a>$/, '');
        if (href && KNOWN_BM.has(href)) { const at = out.length; IN_LINK = true; walk(inner, kind); IN_LINK = false; const kids = out.splice(at); out.push(new InternalHyperlink({ anchor: href, children: kids })); }
        else walk(inner, kind);
      }
      else if (tk.startsWith('<r>')) walk(tk.slice(3, -4), 'redn');   // 用户 2026-10-04 速查 48：常规字重红字（口诀首字）
      else if (tk.startsWith('<k>')) walk(tk.slice(3, -4), 'keyn');   // 常规字重蓝字（A / B 成对项）
      else if (tk.startsWith('<em>')) {
        /* SD-75：颜色由源标记的语义决定，不再仅因含数字就自动改蓝。
           <em>＝选定的边界 / 警戒 / 关键动作（红）；<b>＝选定的记忆值（蓝）；
           <strong>＝一般黑粗。这样同一句里可按逻辑有选择地安排红蓝重点。 */
        const inner = tk.slice(4, -5);
        walk(inner, /^gray/.test(kind || '') ? 'graybold' : 'red');
      }
      /* <b>…</b>＝要记的数值：深蓝加粗（SD-63）。红色优先，灰色解释段内不变蓝 */
      else if (/^<b>/.test(tk)) walk(tk.slice(3, -4), kind === 'red' ? 'red' : (/^gray/.test(kind || '') ? 'graybold' : 'key'));
      else if (/^<br/.test(tk)) out.push(new TextRun({ break: 1 }));
      else if (tk.startsWith('<small>')) walk(tk.slice(7, -8), 'gray');      /* SD-33 学习解释：灰色小字 */
      else if (tk === '〔待补来源〕') { if (!HIDE_TBD) push(tk, 'gray'); }      /* 来源待补标记：成品不显示，汇总到条目来源行 */
      else walk(tk.slice(8, -9), kind === 'red' ? 'red' : (/^gray/.test(kind || '') ? 'graybold' : 'bold'));
      l = mm.index + tk.length;
    }
    push(s.slice(l), kind);
  };
  walk(text, undefined);
  last = text.length; m = null; re.lastIndex = 0;
  return out.length ? out : [new TextRun({ text: '', font: FF, size: 20 })];
}

const P = (text, o = {}) => new ParagraphX({
  children: runs(text, o),
  spacing: { before: o.before !== undefined ? o.before : 40, after: o.after !== undefined ? o.after : 40, line: 285 },   // SD-228：正文段距 3→2pt、行距 15→14.25pt
  indent: o.ind ? { left: o.ind } : undefined,
  alignment: o.align,
  keepNext: o.keepNext || undefined
});

/* 「0.1　飞机尺寸…」→ 书签名 SEC_0_1，供导航表 PAGEREF 引用 */
function bmk(text) {
  const m = String(text).match(/^(\d+(?:\.\d+)*)[\s\u3000]/);
  return m ? 'SEC_' + m[1].replace(/\./g, '_') : null;
}
let AFTER_H1 = false;
const NO_SEC_BREAK = !!process.env.NO_SEC_BREAK;   // 速查区单独成册等场合可关掉「每节另起一页」
function H(text, level, brk, forceId) {
  const sizes = { 1: 30, 2: 24, 3: 21, 4: 20 };
  const id = forceId || (level <= 2 ? bmk(text) : null);
  const star = STAR.get(String(text).trim()) || STAR.get(String(text).replace(/^\d+\.\s+/, '').trim());
  text = unesc(String(text));
  const isItem = /^(\d+\. |[A-Z]-\d+\u3000)/.test(text);
  const secBreak = level === 2 && /^\d+\.\d+[\s\u3000]/.test(text) && !AFTER_H1 && !NO_SEC_BREAK && !COMPACT;   // 速查组名带节号（SD-117）不另起一页
  AFTER_H1 = level === 1;
  const HC = { 1: H1_C, 2: H2_C, 3: H3_C, 4: H3_C }[level];
  const tr = new TextRun({ text, font: FF_HEAD, size: sizes[level], bold: true, color: HC, style: level === 1 ? 'HdrChap' : level === 2 ? 'HdrSec' : undefined });
  return new ParagraphX({
    heading: level === 1 ? HeadingLevel.HEADING_1 : level === 2 ? HeadingLevel.HEADING_2 : level === 3 ? HeadingLevel.HEADING_3 : HeadingLevel.HEADING_4,
    children: (id ? [new Bookmark({ id, children: [tr] })] : [tr]).concat(star ? [new TextRun({ text: '　' + star, font: FF_HEAD, size: sizes[level] - 2, color: '7F7F7F' })] : []).concat(level === 1 ? [SECMARK()] : []),
    spacing: { before: level === 1 ? 320 : level >= 3 ? 120 : 220, after: level === 1 ? 140 : level >= 3 ? 50 : 100 },   // SD-228（2026-10-22 用户「收紧间距要」）：条目标题前 11→6pt、后 5→2.5pt
    /* 印刷版层级（2026-09-29）：章标题下粗黑线；节标题下细线；条目标题左侧竖条 */
    border: level === 1 ? { bottom: { style: BorderStyle.SINGLE, size: 12, color: H1_LINE, space: 6 } }
          : level === 2 ? { bottom: { style: BorderStyle.SINGLE, size: 6, color: H2_LINE, space: 4 } }
          : undefined,   // SD-97：条目标题不再画左侧竖条
    keepNext: true,                                  // 标题永远与下文同页
    /* 速查区竖版：排版预检发现会被拆页的表，其条目标题另起一页（BREAK_BEFORE=21,35）；
       印刷版：每个 x.y 节另起一页（紧跟章标题的第一节除外） */
    pageBreakBefore: !!brk || secBreak || (COMPACT && BREAKS.has((String(text).match(/^(\d+)\. /) || [])[1])) || itemBreak(text)
      || (level >= 3 && PBREAK.has(String(text).replace(/\s+/g, '')))   // SD-97 孤行兜底（fit_fix 写入 P:）
  });
}
/* 全书预排版（book_break.py）：条目标题按出现顺序编号，BREAK_IDX 里的条目另起一页 */
let ITEM_IDX = 0;
const BREAK_IDX = new Set(String(process.env.BREAK_IDX || '').split(',').filter(Boolean).map(Number));
function itemBreak(text) {
  if (!/^(\d+\. |[A-Z]-\d+\u3000)/.test(String(text))) return false;
  ITEM_IDX += 1;
  return BREAK_IDX.has(ITEM_IDX) && !ITEM_SKIP.has(ITEM_IDX);
}
const BREAKS = new Set(String(process.env.BREAK_BEFORE || '').split(',').filter(Boolean));

function bullet(text, depth) {
  return new ParagraphX({
    children: runs(text),
    bullet: { level: depth },
    spacing: { before: 40, after: 40, line: 290 }
  });
}
function numbered(text, depth) {
  return new ParagraphX({
    children: runs(text),
    numbering: { reference: 'num', level: depth },
    spacing: { before: 40, after: 40, line: 290 }
  });
}

function codeBlock(lines) {
  return new Table({
    columnWidths: [TOTAL],
    width: { size: TOTAL, type: WidthType.DXA },
    rows: [new TableRow({
      children: [new TableCell({
        width: { size: TOTAL, type: WidthType.DXA },
        shading: { type: ShadingType.CLEAR, color: 'auto', fill: CODE },
        borders: {
          top: { style: BorderStyle.SINGLE, size: 2, color: LINE }, bottom: { style: BorderStyle.SINGLE, size: 2, color: LINE },
          left: { style: BorderStyle.SINGLE, size: 12, color: GRAY }, right: { style: BorderStyle.SINGLE, size: 2, color: LINE }
        },
        margins: { top: 80, bottom: 80, left: 140, right: 100 },
        children: lines.map(l => new ParagraphX({
          children: [new TextRun({ text: l || ' ', font: FF_MONO, size: 17 })],
          spacing: { before: 0, after: 0, line: 250 }
        }))
      })]
    })]
  });
}


/* ---------- 模块速查导航表（页码用 PAGEREF 域，F9 刷新） ---------- */
/* ---------- 目录页下方的「章节快速跳转」表：点章名跳到该章首页 ---------- */
function navTable(rows) {
  const W = [SC(1500), TOTAL - SC(1500) - SC(2600), SC(2600)];
  const cell = (children, o = {}) => new TableCell({
    width: { size: o.w, type: WidthType.DXA },
    shading: { type: ShadingType.CLEAR, color: 'auto', fill: o.fill || 'FFFFFF' },
    margins: { top: 20, bottom: 20, left: 110, right: 110 },
    verticalAlign: VerticalAlign.CENTER,
    borders: {
      top: { style: BorderStyle.SINGLE, size: 2, color: LINE }, bottom: { style: BorderStyle.SINGLE, size: 2, color: LINE },
      left: { style: BorderStyle.SINGLE, size: 2, color: LINE }, right: { style: BorderStyle.SINGLE, size: 2, color: LINE }
    },
    children
  });
  const hdr = new TableRow({
    tableHeader: true,
    children: ['编　号', '知　识　点', '页　码'].map((t, i) => cell(
      [new ParagraphX({ alignment: AlignmentType.CENTER, spacing: { before: 4, after: 4, line: 205 },
        children: [new TextRun({ text: t, font: FF, size: 18, bold: true })] })],
      { w: W[i], fill: HDR_F }))
  });
  const body = rows.map((r, ri) => {
    const fill = ri % 2 ? ALT : 'FFFFFF';
    const id = 'SEC_' + r.id.replace(/\./g, '_');
    return new TableRow({
      cantSplit: true,
      children: [
        cell([new ParagraphX({ alignment: AlignmentType.CENTER, spacing: { before: 4, after: 4, line: 205 },
          children: [new TextRun({ text: r.id, font: FF, size: 18, bold: true })] })], { w: W[0], fill }),
        cell([new ParagraphX({ spacing: { before: 4, after: 4, line: 205 }, children: runs(r.title, { size: 18 }) })], { w: W[1], fill }),
        cell([new ParagraphX({ alignment: AlignmentType.CENTER, spacing: { before: 4, after: 4, line: 205 },
          children: [new PageReference(id)] })], { w: W[2], fill })
      ]
    });
  });
  return new Table({ columnWidths: W, width: { size: W[0] + W[1] + W[2], type: WidthType.DXA }, rows: [hdr, ...body] });
}

/* 单元格按 <br> 分段排版前，把跨段的 <em>/<strong>/<small> 在每段首尾补齐，避免标签原样漏到成品里 */
function balanceBr(text) {
  const segs = String(text).split(/<br\s*\/?>/);
  if (segs.length < 2) return text;
  let open = [];
  return segs.map(seg => {
    const pre = open.map(t => '<' + t + '>').join('');
    const st = open.slice();
    const re = /<(\/?)(em|strong|small)>/g; let m;
    while ((m = re.exec(seg)) !== null) {
      if (!m[1]) st.push(m[2]);
      else { const k = st.lastIndexOf(m[2]); if (k >= 0) st.splice(k, 1); }
    }
    open = st;
    return pre + seg + st.slice().reverse().map(t => '</' + t + '>').join('');
  }).join('<br>');
}

/* ---------- 内嵌 HTML 表格 ---------- */
function parseHtmlTable(html) {
  const rows = [];
  const trRe = /<tr([^>]*)>([\s\S]*?)<\/tr>/g;
  let m;
  while ((m = trRe.exec(html)) !== null) {
    const cls = (m[1].match(/class="([^"]*)"/) || [, ''])[1];
    const cells = [];
    const cRe = /<(td|th)([^>]*)>([\s\S]*?)<\/\1>/g;
    let c;
    while ((c = cRe.exec(m[2])) !== null) {
      const at = c[2];
      cells.push({
        head: c[1] === 'th',
        cls: (at.match(/class="([^"]*)"/) || [, ''])[1],
        colspan: parseInt((at.match(/colspan="(\d+)"/) || [, 1])[1], 10),
        rowspan: parseInt((at.match(/rowspan="(\d+)"/) || [, 1])[1], 10),
        text: balanceBr(c[3])
      });
    }
    rows.push({ cls, cells });
  }
  return rows;
}

/* 表格后的间隔段落：若紧接着是标题或分页符，则不加（避免多出一张空白页） */
function tableGap(src, i) {
  let j = i;
  while (j < src.length && !src[j].trim()) j++;
  const nxt = j < src.length ? src[j].trim() : '';
  if (!nxt || nxt.startsWith('#') || nxt === '%%PAGEBREAK%%' || nxt === '---') return null;
  if (/^(解释：|公司差异：|注：|<strong>注|出处：)/.test(nxt)) return null;   // 表后解释 / 差异 / 注紧跟表格
  return P('', { before: 0, after: 60 });
}

/* 窄表 + 长通栏说明：说明行若在窄表里要折成 4 行以上，就移到表外（前提行放表前、注释 / 警示行放表后），
   让表格保持按内容收窄，说明文字按正文宽度排，不再被挤成一长条 */
let PROBE = false, TBL_IDX = -1, KEEP_LAST = false, FORCE_BRK = false;
/* KEEP_FORCE 文件（fit_fix.py 维护）：一行一个表签名＝强制整表同页；「~N:签名」＝整表同页并按第 N 级压缩（SD-80）；「!签名」＝已放弃（fit_fix 自用） */
const NCOND = new Map();   // SD-130 表外注段落收紧字距（fit_fix 写入 N:）
const FIG_PARAS = new Set();   // 2026-10-22：插图段 / 图注——整表移页回溯「与下段同页」串时不越过插图（1.2-1 新图 + 自动增压表一起移页、放不下又拆开）
let SIDE_FILL = false, SIDE_SLACK = 0, PAIR_MODE = false;   // 第 109 条：图表并排栏内的表占满栏宽；SIDE_SLACK：表按内容放宽后余下的栏宽（退给图栏）
const FFIX = new Map();   // SD-148 实测拉满（fit_fix 写入 F:）
const BWFIX = new Map();   // 2026-10-15 借宽（fit_fix 写入 BW:收列:借出列:DXA:签名）：孤字 / 省行列向本表可借出宽度最多的列借，表总宽不变，定宽表也生效
const FIGW = new Map();   // 1020R1：图文件名 → 实测放大后的宽度 mm
const BRKSIG = new Set(), SPLITB = new Map();
const KEEP_FORCE = new Set(), SHRINK = new Map(), WFIX = new Map(), NWFIX = new Map(), SPLITOK = new Set(), PBREAK = new Set(), CONDENSE = new Map();   // CONDENSE：签名 → [[首行前 10 字, 级]]（末行孤字收紧字距，fit_fix 写入 C:）
if (process.env.KEEP_FORCE && fs.existsSync(process.env.KEEP_FORCE))
  for (const l0 of fs.readFileSync(process.env.KEEP_FORCE, 'utf8').split('\n')) {
    const l = l0.trim(); if (!l || l.startsWith('!')) continue;
    const w = l.match(/^W:(\d+):(\d+):(.+)$/);   // SD-85 实测加宽：W:列号:加宽DXA:签名
    if (w) { if (!WFIX.has(w[3])) WFIX.set(w[3], []); WFIX.get(w[3]).push([+w[1], +w[2]]); continue; }
    const nw = l.match(/^NW:(\d+):(\d+):(.+)$/);   // SD-144 实测收窄：NW:列号:收窄DXA:签名（layout_measure 保证不增行）
    if (nw) { if (!NWFIX.has(nw[3])) NWFIX.set(nw[3], []); NWFIX.get(nw[3]).push([+nw[1], +nw[2]]); continue; }
    const fw = l.match(/^FW:([\d.]+):(.+)$/);   // 1020R1 图宽实测（fit_fix 写入 FW:宽度mm:图文件名）：独立插图按版面空白放大
    if (fw) { FIGW.set(fw[2].trim(), +fw[1]); continue; }
    const bw = l.match(/^BW:(\d+):(\d+):(\d+):(.+)$/);
    if (bw) { if (!BWFIX.has(bw[4])) BWFIX.set(bw[4], []); BWFIX.get(bw[4]).push([+bw[1], +bw[2], +bw[3]]); continue; }
    if (/^BWB:/.test(l)) continue;
    if (/^WZ:/.test(l)) continue;   // 2026-10-23（SD-232 ⑨）：fit_fix 列宽冻结记录，生成器不用
    const ff = l.match(/^F:(\d+):(\d+):(.+)$/);
    if (ff) { if (!FFIX.has(ff[3])) FFIX.set(ff[3], []); FFIX.get(ff[3]).push([+ff[1], +ff[2]]); continue; }
    if (l.startsWith('S:')) { SPLITOK.add(l.slice(2)); continue; }   // SD-87 允许按块分页的块索引表
    if (l.startsWith('P:')) { PBREAK.add(l.slice(2)); continue; }
    if (l.startsWith('B:')) { BRKSIG.add(l.slice(2)); continue; }   // SD-218：整表移到下一页（fit_fix 按实测写入，只在本次运行内有效）
    { const sb = l.match(/^SB:(\d+):(.+)$/); if (sb) { if (!SPLITB.has(sb[2])) SPLITB.set(sb[2], []); SPLITB.get(sb[2]).push(+sb[1]); continue; } }   // SD-218：大表在第 k 行数据前拆开、后半另起一页
    { const nn = l.match(/^N:(\d):(.+)$/); if (nn) { NCOND.set(nn[2], +nn[1]); continue; } }
    { const c = l.match(/^C:(\d):(.+)\|([^|]*)$/); if (c) { if (!CONDENSE.has(c[2])) CONDENSE.set(c[2], []); CONDENSE.get(c[2]).push([c[3], +c[1]]); continue; } }    // SD-97 孤行兜底：该条目标题另起一页
    if (/^WB?:/.test(l)) continue;
    const m = l.match(/^Z?~(\d):(.+)$/);   // Z~：fit_fix 本次运行内的收紧（不跨运行保留）
    if (m) { SHRINK.set(m[2], +m[1]); KEEP_FORCE.add(m[2]); } else KEEP_FORCE.add(l);
  }
const TBL_DUMPS = [];
const TBL_TARGET = [];

/* SD-136 插图（2026-10-04 用户「笔记中加系统图」）：
   %%FIG%% 文件 | 图注 | 宽度mm [| 同页] [| 左] → 整幅图居中，下接图注；「同页」：图注与紧接的表同页（上图下表，SD-207）；「左」：图靠左、图注在图下居中（SD-208）
   %%FIGSIDE%% 文件 | 图注 | 宽度mm      → 紧接的下一张 HTML 表与图并排：左图右表
   %%FIGRIGHT%% 文件 | 图注 | 宽度mm     → 紧接的下一张 HTML 表与图并排：左表右图（2026-10-17 用户：速查窄表右侧空位「配图」）
   文件路径相对 notes_src/（或 DOC_FIG_DIR），PNG / JPG；图注小号灰字、居中 */
const FIG_CAPPED = { n: 0 };   // 按版心高缩小的图数（构建结束打印）
function figParts(spec, keepCap, alignLeft) {
  const [file, cap, wmm] = spec.split('|').map(x => (x || '').trim());
  const path = require('path');
  const base = process.env.DOC_FIG_DIR || path.join(process.cwd(), 'notes_src');
  const full = path.isAbsolute(file) ? file : path.join(base, file);
  const data = fs.readFileSync(full);
  const isPng = data.slice(1, 4).toString() === 'PNG';
  let pw = 1000, ph = 1000;
  if (isPng) { pw = data.readUInt32BE(16); ph = data.readUInt32BE(20); }
  let wpx = Math.round((+wmm || 120) / 25.4 * 96), hpx = Math.round(wpx * ph / pw);
  // 11-11 第六轮：图高上限——图 + 图注不超过版心高（版心 − 900 DXA 留给图注与段距），超了等比缩小。原来没有上限，竖长的 QRH 旁注图在横版被页底裁掉
  const HMAX = Math.floor((PAGE_HT - M_TOP - M_BOT - 900) / 1440 * 96);
  if (hpx > HMAX) { wpx = Math.round(wpx * HMAX / hpx); hpx = HMAX; FIG_CAPPED.n++; }
  const indR = alignLeft ? Math.max(0, TOTAL - Math.round(wpx / 96 * 1440)) : 0;   // SD-208：「左」——图靠左（与表格左缘对齐），图注在图正下方居中
  const img = new ParagraphX({ alignment: alignLeft ? AlignmentType.LEFT : AlignmentType.CENTER, keepNext: true, spacing: { before: 60, after: 40 },
    children: [new ImageRun({ type: isPng ? 'png' : 'jpg', data, transformation: { width: wpx, height: hpx } })] });
  FIG_PARAS.add(img);
  const capP = cap ? new ParagraphX({ alignment: AlignmentType.CENTER, spacing: { before: 0, after: 120 }, keepNext: !!keepCap, indent: indR ? { right: indR } : undefined,   // SD-207：图下紧跟表格（上图下表）时图注与表同页
    children: [new TextRun({ text: cap, font: FF, size: 16, color: GRAY })] }) : null;
  if (capP) FIG_PARAS.add(capP);
  return { img, capP, wtw: Math.round((+wmm || 120) * 56.7) };
}
/* 1019R6（记录第 16 条 ND 符号表）：单元格内放小图——格内只写 <img src="figures/…png" w="宽度mm">，按 PNG 原比例缩放、格内居中 */
function cellImgParas(text) {
  // 11-16：允许图后跟读屏文字 <span class="sr">…</span>（App 里视觉隐藏；Word 同样只放图）——原式不认，14 格把 <img> 原样印成了正文（1.3 / 1.6 / 1.8 / 1.14）
  const m = /^\s*<img\s+src="([^"]+)"(?:\s+w="([\d.]+)")?\s*\/?>\s*(?:<span class="sr">[^<]*<\/span>\s*)?$/.exec(String(text || ''));
  if (!m) return null;
  const path = require('path');
  const base = process.env.DOC_FIG_DIR || path.join(process.cwd(), 'notes_src');
  const full = path.isAbsolute(m[1]) ? m[1] : path.join(base, m[1]);
  const data = fs.readFileSync(full);
  const isPng = data.slice(1, 4).toString() === 'PNG';
  let pw = 1000, ph = 1000;
  if (isPng) { pw = data.readUInt32BE(16); ph = data.readUInt32BE(20); }
  const wpx = Math.round((+m[2] || 15) / 25.4 * 96), hpx = Math.round(wpx * ph / pw);
  return [new ParagraphX({ alignment: AlignmentType.CENTER, spacing: { before: 40, after: 40 },
    children: [new ImageRun({ type: isPng ? 'png' : 'jpg', data, transformation: { width: wpx, height: hpx } })] })];
}

/* SD-218：大表按 fit_fix 实测在第 k 行数据前拆成两截、后半另起一页（各带表头）。两截都带着整张表的全部行，
   不属于本截的行标 ghost（参与列宽 / 对齐 / 加点判断、不印出）——两截的列宽与排法和整表完全一致 */
function coreSplit(h) {
  const pr = parseHtmlTable(h);
  const sig = secSig(pr.map(r => r.cells.map(c => unesc(String(c.text).replace(/<[^>]+>/g, ''))).join('')).join('').replace(/[^\p{L}\p{N}]/gu, '').slice(0, 80));
  const rows = String(h).match(/<tr[\s\S]*?<\/tr>/g) || [];
  let lead = 0; while (lead < rows.length && /class="(hdr|premise)/.test(rows[lead])) lead++;
  const data = rows.slice(lead);
  const ks = [...new Set((SPLITB.get(sig) || []).filter(k => k >= 1 && k < data.length))].sort((a, b) => a - b);
  if (!ks.length) return [htmlTableCore(h)];
  if (SIDE_FILL) { FORCE_BRK = true; try { return [htmlTableCore(h)]; } finally { FORCE_BRK = false; } }   // 1021：图表并排的表不拆（B20）——拆开记录改为整组（图 + 表）移到下一页，见 FIGSIDE 分支
  const open = (String(h).match(/^\s*<table[^>]*>/) || ['<table class="ftn">'])[0].trim();
  const ghost = tr => /^<tr\s+class="/.test(tr) ? tr.replace(/^<tr\s+class="/, '<tr class="ghost ') : tr.replace(/^<tr\b/, '<tr class="ghost"');
  const part = (a, b) => open + '\n' + rows.slice(0, lead).join('\n') + '\n' + data.map((tr, j) => (j >= a && j < b) ? tr : ghost(tr)).join('\n') + '\n</table>';
  const bounds = [0, ...ks, data.length], out = [];
  for (let q = 0; q < bounds.length - 1; q++) {
    FORCE_BRK = q > 0;
    try { out.push(htmlTableCore(part(bounds[q], bounds[q + 1]))); } finally { FORCE_BRK = false; }
  }
  return out;
}
function htmlTable(html) {
  if (!PROBE) TBL_IDX++;
  const parsed = parseHtmlTable(html);
  if (!parsed.length || !(COMPACT || FIT_ALL)) return coreSplit(html);
  const visC = (t) => { let n = 0; for (const ch of unesc(String(t).replace(/<[^>]+>/g, '').replace(HIDE_TBD ? /〔待补来源〕/g : /(?!)/g, ''))) n += /[\u2E80-\u9FFF\uFF00-\uFFEF\u2190-\u21FF\u2200-\u22FF\u00B1\u00D7]/.test(ch) ? 2 : 1.05; return n; };
  const nCols = parsed[0].cells.reduce((a, c) => a + c.colspan, 0) || 2;
  const need = new Array(nCols).fill(0);
  parsed.forEach(r => {
    if (/note|premise|warn/.test(r.cls)) return;
    let ci = 0;
    r.cells.forEach(c => { if (c.colspan === 1 && ci < nCols)
      need[ci] = Math.max(need[ci], ...String(c.text).split(/<br\s*\/?>/).map(visC)); ci += c.colspan; });
  });
  const natural = need.reduce((a, n) => a + Math.min(n, 64) * 96 + 370, 0);
  const tw = Math.min(TOTAL, natural);
  const isFull = r => (/note|warn/.test(r.cls) && r.cells.length === 1) || r.cls.includes('premise');   // 前提行不论几格都移出表格
  const rowText = r => r.cells.map(c => String(c.text)).filter(x => x.trim()).join('<br>');
  const lines = r => rowText(r).split(/<br\s*\/?>/).reduce((a, sg) => a + Math.max(1, Math.ceil(visC(sg) * 96 / Math.max(900, tw - 180))), 0);
  /* 通栏前提行一律移到表前作正文段落；较长的通栏注释行（约 40 字以上）或窄表里要折 4 行以上的注释移到表后。
     警示行（warn）保留在表内。用户要求：文字单独列出，下面附表格，不要为迁就表格把文字堆在一起（2026-09-29） */
  const fd = parsed.findIndex(r => !/hdr|premise/.test(r.cls));   // 第一行数据行（表头前后的前提行都算表前）
  const lastD = parsed.length - 1 - [...parsed].reverse().findIndex(r => !/note|warn|premise/.test(r.cls));
  const out = parsed.filter((r, k) => isFull(r) &&
    ((r.cls.includes('premise') && k < fd) || (/note|warn/.test(r.cls) && k > lastD)));
  /* 单列表（只有一个表头 + 内容格）不是表格结构：排成「表头：」引导的正文段落 */
  if (nCols === 1) {
    const outP = [];
    parsed.forEach(r => r.cells.forEach(c => {
      const segs = balanceBr(String(c.text)).split(/<br\s*\/?>/).filter(x => x.trim());
      if (r.cls.includes('hdr') || c.head) outP.push(new ParagraphX({ children: runs('<strong>' + segs.join(' ') + '</strong>', { size: 19 }), spacing: { before: 60, after: 20, line: 290 }, keepNext: true }));
      else segs.forEach(sg => outP.push(new ParagraphX({ children: runs(sg.trim(), { size: 19 }), spacing: { before: 20, after: 20, line: 290 } })));
    }));
    return outP;
  }
  /* 表格中间的通栏注释 / 警示行：把表拆成「表 → 段落 → 表（带表头）」，不在表中间夹整行说明（2026-09-29 终检）。
     跨越该行的合并单元格存在时不拆。 */
  const spans = [];
  { const occ2 = []; parsed.forEach((r, ri) => { let ci = 0; r.cells.forEach(c => { while (occ2[ri] && occ2[ri][ci]) ci++;
      if (c.rowspan > 1) spans.push([ri, ri + c.rowspan - 1]);
      for (let rr = ri; rr < ri + c.rowspan; rr++) { occ2[rr] = occ2[rr] || []; for (let cc = ci; cc < ci + c.colspan; cc++) occ2[rr][cc] = true; }
      ci += c.colspan; }); }); }
  const mids = parsed.map((r, k) => k).filter(k => isFull(parsed[k]) && /note|warn|premise/.test(parsed[k].cls) && k > fd && k < lastD
    && !spans.some(([a0, b0]) => a0 < k && b0 > k));
  if (CELL_DUMP_F) TBL_META = { before: [], after: [], splitAt: [] };
  if (!out.length && !mids.length) return coreSplit(html);   // SD-218：大表按实测拆开（此前这条最常见的路径漏了）
  const firstData = parsed.findIndex(r => !/hdr|premise/.test(r.cls));
  const pre = [], post = [];
  const trRe = /<tr([^>]*)>([\s\S]*?)<\/tr>/g;
  let idx = -1;
  const kept = html.replace(trRe, (all) => { idx++; const r = parsed[idx];
    if (!out.includes(r)) return all;
    (idx < firstData ? pre : post).push(r); return ''; });
  /* 表外注解段：警示 / 最高优先级用黄底，文字中的关键动作仍由 <em> 标红。 */
  const barOf = (cls) => /warn|priority/.test(cls) ? PRIORITY_BAR_C : cls.includes('premise') ? PRE_BAR_C : NOTE_BAR;
  const fillOf = (cls) => /warn|priority/.test(cls) ? PRIORITY_F : cls.includes('premise') ? PRE_F : NOTE_F;
  const para = (r) => new ParagraphX({
    children: runs(String(r.cells[0].text).replace(/<br\s*\/?>/g, '\n'), { size: 18 }).map(x => x),
    spacing: { before: 60, after: 60, line: 270 }, indent: { left: 120, right: 80 },
    shading: { type: ShadingType.CLEAR, color: 'auto', fill: fillOf(r.cls) },
    border: { left: { style: BorderStyle.SINGLE, size: 12, color: barOf(r.cls), space: 8 } },
    keepNext: pre.includes(r)
  });
  /* SD-171（2026-10-09 用户：「有些知识点涉及到父子项的并没有按照父子项的逻辑使用小圆点和短线」）：
     移出表格的前提 / 注解 / 警示段同样按 B7 父子层级——以「：」结尾的短引语（≤ 约 70 宽、引语本身无「，。；」）后面紧跟 ≥ 2 段的，
     引语加粗，后面各段排「– 子项」（悬挂）；子项到下一个引语、粗体「标签：」新项或注 / 警告为止；已编号 ①② 的子项不加短线。 */
  const pcPlain = (sg) => unesc(String(sg).replace(/<[^>]+>/g, '')).trim();
  const DASH0 = /^[-–—]\s+/;   // 源文件以「- 」开头的段
  const pcVis = (p) => [...p].reduce((n, ch) => n + (/[\u2E80-\u9FFF\uFF00-\uFFEF]/.test(ch) ? 2 : 1), 0);
  const pcParent = (p) => /[：:]$/.test(p) && pcVis(p) <= 70 && !/[，。；]/.test(p.replace(/[：:]$/, ''));
  const pcNewItem = (sg, p) => pcParent(p) || /^(注|警告|公司差异)[：:]/.test(p) || /^\s*<strong>[^<]{1,16}[：:]\s*<\/strong>/.test(sg);
  const pcRoles = (segs) => { const P0 = segs.map(pcPlain), role = segs.map(() => '');
    for (let k = 0; k < segs.length; k++) { if (!pcParent(P0[k])) continue;
      let e = k + 1; while (e < segs.length && !pcNewItem(segs[e], P0[e])) e++;
      if (e - k - 1 >= 2) { role[k] = 'p'; for (let j = k + 1; j < e; j++) role[j] = /^[①-⑳]/.test(P0[j]) ? 'n' : 'c'; k = e - 1; } }
    return role; };
  const paras = (arr, kn) => arr.flatMap(r => { const segsR = balanceBr(rowText(r)).split(/<br\s*\/?>/).filter(x => x.trim()); const roleR = pcRoles(segsR);
    return segsR.map((sg, k, a) => new ParagraphX({
    children: runs(((roleR[k] === 'c' || DASH0.test(pcPlain(sg))) ? '– ' : (roleR[k] === 'p' && !LEAD_OLD && !process.env.DOC_LEAD_LONE_NODOT) ? '• ' : '') + sg.trim().replace(/^[-–—]\s+/, ''), { size: 19, ...(roleR[k] === 'p' ? { bold: true, ...(!LEAD_OLD && !BW ? { color: LEAD_C } : {}) } : {}) }),   // SD-180：引导语深蓝；源文件「- 」分项去掉原连字符（2026-10-14 校对：曾印成「– -」）
    spacing: { before: k ? 20 : 100, after: k === a.length - 1 ? 100 : 20, line: 290 },
    /* 警示 / 前提 / 注 行移出表格后保留左侧竖条与淡底色 */
    indent: /warn|premise|note/.test(r.cls) ? ((roleR[k] === 'c' || DASH0.test(pcPlain(sg))) ? { left: 300, right: 80, hanging: 180 } : roleR[k] === 'n' ? { left: 300, right: 80 } : { left: 120, right: 80 }) : undefined,
    shading: /warn|premise|note/.test(r.cls) ? { type: ShadingType.CLEAR, color: 'auto', fill: fillOf(r.cls) } : undefined,
    border: /warn|premise|note/.test(r.cls) ? { left: { style: BorderStyle.SINGLE, size: 14, color: barOf(r.cls), space: 8 } } : undefined,
    keepNext: kn || pre.includes(r)
  })); });
  /* SD-71：表末通栏注解行（移出表格成段落）与表格末行同页 */
  if (CELL_DUMP_F) { const segOf = (r) => { const sg = balanceBr(rowText(r)).split(/<br\s*\/?>/).filter(x => x.trim()), ro = pcRoles(sg);
      return { kind: /warn/.test(r.cls) ? 'warn' : r.cls.includes('premise') ? 'premise' : 'note', items: sg.map((x, k) => ({ role: ro[k] === 'p' ? 'parent' : ro[k] === 'c' ? 'sub' : ro[k] === 'n' ? 'num' : 'plain', level: (ro[k] === 'c' || ro[k] === 'n') ? 1 : 0, bullet: (ro[k] === 'c' || DASH0.test(pcPlain(x))) ? '–' : (ro[k] === 'p' && !LEAD_OLD && !process.env.DOC_LEAD_LONE_NODOT) ? '•' : '', html: x.trim().replace(/^[-–—]\s+/, '') })) }; };
    TBL_META = { before: pre.map(segOf), after: post.map(segOf), splitAt: mids.map(k => k - firstData), mid: mids.map(k => segOf(parsed[k])) }; }
  if (!mids.length) { const kl = KEEP_LAST; if (post.length) KEEP_LAST = true; const core = coreSplit(kept); KEEP_LAST = kl; return [...paras(pre), ...core, ...paras(post)]; }
  const rowsHtml = []; html.replace(trRe, (all) => { rowsHtml.push(all); return all; });
  const hdrIdx = parsed.map((r, k) => k).filter(k => k < firstData && parsed[k].cls.includes('hdr'));
  const hdrHtml = hdrIdx.map(k => rowsHtml[k]).join('\n');
  const partsOut = [...paras(pre)];
  let cur = [];
  /* SD-71：表中注解行把表拆成几段时，前一段末行、注解段与后一段首行互相「与下段同页」，不在注解处断开 */
  let partNo = 0;
  const flush = (bindNext) => { if (cur.length) { const kl = KEEP_LAST; if (bindNext) KEEP_LAST = true;
    /* 用户 2026-10-03：表格被注解行拆成几段时，只有第一段印表头；后面几段的表头标 ghost，参与列规则判断但不印出 */
    const hdrPart = partNo++ === 0 ? hdrHtml : hdrHtml.replace(/class="hdr/g, 'class="hdr ghost');
    partsOut.push(htmlTableCore(((String(html).match(/^\s*<table[^>]*>/) || ['<table class="ftn">'])[0].trim()) + '\n' + hdrPart + '\n' + cur.join('\n') + '\n</table>')); KEEP_LAST = kl; } cur = []; };   // 保留原表标注（split-ok 等）
  parsed.forEach((r, k) => {
    if (k < firstData || out.includes(r)) return;
    if (mids.includes(k)) { flush(true); partsOut.push(...paras([r], true)); return; }
    cur.push(rowsHtml[k]);
  });
  flush(post.length > 0);
  return [...partsOut, ...paras(post)];
}

function htmlTableCore(html) {
  const parTbl = /^\s*<table[^>]*\bparallel\b/.test(String(html));   // SD-133：<table class="ftn parallel">＝并列对照 / 清单表：首列不加粗，表头标 col-bullet 时首列也加点
  const parsed = parseHtmlTable(html);
  if (!parsed.length) return null;
  const nCols = parsed[0].cells.reduce((a, c) => a + c.colspan, 0) || 2;

  /* 列宽按内容长度加权：取每列最长单元格的视觉宽度（中日韩字符算 2） */
  const vis = (t) => {
    const s = unesc(String(t).replace(/<[^>]+>/g, '').replace(HIDE_TBD ? /〔待补来源〕/g : /(?!)/g, '')).replace(/\*\*/g, '');
    let n = 0;
    for (const ch of s) n += /[\u2E80-\u9FFF\uFF00-\uFFEF\u2190-\u21FF\u2200-\u22FF\u00B1\u00D7]/.test(ch) ? 2 : 1;
    return n;
  };
  /* 占位网格：rowspan 会让后续行少一个单元格，必须据此推算每个单元格真正的起始列 */
  const occ = [];
  const startCol = [];                         // startCol[ri][k] = 第 ri 行第 k 个单元格的起始列
  parsed.forEach((r, ri) => {
    if (!occ[ri]) occ[ri] = [];
    startCol[ri] = [];
    let ci = 0;
    r.cells.forEach((c, k) => {
      while (occ[ri][ci]) ci++;
      startCol[ri][k] = ci;
      for (let rr = ri; rr < ri + c.rowspan; rr++) {
        if (!occ[rr]) occ[rr] = [];
        for (let cc = ci; cc < ci + c.colspan; cc++) occ[rr][cc] = true;
      }
      ci += c.colspan;
    });
  });

  /* SD-78 语义分层（2026-09-30 用户：「结合语义去判断是否有多个并列的语义，通过加点可以让思路和语义更明确，不一定那么死板」）
     只改成品排版，notes_src 一字不动；放在列宽 / 表高估算之前，估算按拆分后的段落计算。
     ① 同一格多段（<br>）且语义并列 → 每段「•」；后段以「但 / 因此 / 即 / 其中 / 否则 / 此时 / 然后 / →」等开头的是延续，不拆；
     ② 一段里以「；」连起的几个完整长句（各 ≥ 约 10 字）→ 拆成并列「•」；
     ③ 「引语：子项1；子项2；…」→ 引语一行 + 「– 子项」缩进；
     已有 ①②③ / 编号 / 符号、表头、首列标签、注解行不动；【机型】开头的平行段不再加点（标签本身即标记）。 */
  {
    const MK_B = '', MK_C = '', MK_P = '', MK_Q = '\uE004', MK_N = '\uE005';
    const plainOf = (t) => unesc(String(t).replace(/<[^>]+>/g, '')).trim();
    const pv = (t) => { let n = 0; for (const ch of plainOf(t)) n += /[⺀-鿿＀-￯\u2190-\u21FF\u2200-\u22FF\u00B1\u00D7]/.test(ch) ? 2 : /[A-Z]/.test(ch) ? 1.35 : /[a-z0-9]/.test(ch) ? 1.05 : /\s/.test(ch) ? 0.6 : 1.1; return n; };
    const balanced = (t) => ['em', 'strong', 'b', 'i', 'small', 'span', 'sup', 'sub', 'u'].every(g =>
      (String(t).match(new RegExp('<' + g + '(\\s[^>]*)?>', 'g')) || []).length === (String(t).match(new RegExp('</' + g + '>', 'g')) || []).length);
    const splitOut = (t, sepRe) => { const out = []; let cur = '', dep = 0;
      for (let i = 0; i < t.length; i++) { const ch = t[i];
        if (ch === '<') { const j = t.indexOf('>', i); if (j < 0) { cur += t.slice(i); break; } cur += t.slice(i, j + 1); i = j; continue; }
        if (ch === '&') { const m = /^&[a-zA-Z#0-9]+;/.exec(t.slice(i, i + 10)); if (m) { cur += m[0]; i += m[0].length - 1; continue; } }   // 实体（&lt; &gt;）里的分号不是分隔符
        if (/[（(]/.test(ch)) dep++; else if (/[）)]/.test(ch)) dep = Math.max(0, dep - 1);
        cur += ch; if (dep === 0 && sepRe.test(ch)) { out.push(cur); cur = ''; } }   // 括号里的「；」不拆（「（襟翼 1：250kt；10：210kt）」）
      if (plainOf(cur)) out.push(cur); else if (out.length) out[out.length - 1] += cur;
      return out.every(balanced) ? out : null; };
    /* 引语后面哪几段算它的子项：子项以「；」或无标点相连、到第一个以「。」结尾的为止（列表收尾），其后另起的句子是新的一项；
       子项每段都以「。」结尾（或都不以「。」结尾）时整串都是子项 */
    const kidCount = (arr) => { const k = arr.findIndex(x => /[。．]$/.test(plainOf(x)));
      return (k > 0 && k < arr.length - 1) ? k + 1 : arr.length; };
    const CONT = /^(但|但是|因此|所以|即(?!使)|其中|否则|此时|然后|随后|并且|而且|而|且|或|→|（|\()/;   // 「即使」是新句，不是「即」续句（M8-014）   // 「而」开头的转折续句（1.3 原因表，M3-006）   // 「且 / 或」开头的是上一条件的延续（速查第 120 条两列对照）
    const STRUCT = /^([①-⑳]|\d+[.、)）]\s|[A-Z]-\d+|第 ?\d+ ?[条步]|注[：:]|[▪•·–—-]\s)/;
    /* SD-119 对照表统一（2026-10-03 用户，速查第 11、40 条、1.6 C-4）：表头几列是并列的机型 / 方式（≥ 2 列含 737-NG / 737-8，或有跨列的共有格），
       同一张表只用一种逻辑——① 格子都是一两句短内容：整表居中、不加点（第 40 条）；② 有格子含 ≥ 3 段、父子层级或「- 」子项：
       共有格（跨列）居中，独有格靠左加点（第 11 条三种复飞）。表头已显式 col-bullet 的（用户点名加点）按 ②；首格 class="no-cmp" 不参与。 */
    const segsOf = (c) => String(c.text).split(/<br\s*\/?>/).map(plainOf).filter(Boolean);
    /* SD-268 / SD-272（2026-11-20 用户，1.1.1 / 1.1.11 / 1.2.8，取代 SD-156 / SD-255 旧口径）：
       全书所有对照表（含两型对比表及普通多列对照表如左/右再循环风扇、三种复飞、快速离机/紧急撤离等）的跨列共有格及两型列统一按格内内容判定：
       ① 单独的单一数值 / 范围 /「—」占位符（单段、无中文与分号）→ 居中、不加点；
       ② 其余文字描述格（含跨列共有长文字格）→ 靠左加「•」（含引导语父项靠左与子项靠左）。
       非两型跨列共有格里极短状态词（「禁止 / 允许 / 正常 / 适用 / 不适用 / 无 / 有 / 是 / 否 / 空白」）照短值居中无点。
       td 级显式 center / nodot 的格照标注不动。 */
    const isSingleVal = (c) => {
      const sg = segsOf(c); if (sg.length !== 1) return false;
      const t = sg[0].replace(/\s+/g, '');
      if (!t) return false;
      if (/^[—－\-–\/／]+$/.test(t)) return true;
      return /\d/.test(t) && /^[+\-−–~～≤≥<>±×·.,\/°%℃℉a-zA-Z0-9()（）]+$/.test(t);
    };
    const sharedMark = (c) => {
      // Explicit cell alignment takes precedence over the default for shared cells.
      if (/(^|\s)(cell-bullet|center|nodot)(\s|$)/.test(c.cls || '')) return;
      const sg = segsOf(c), t = sg.length === 1 ? sg[0].replace(/\s+/g, '') : '';
      if (isSingleVal(c) || /^(禁止|允许|正常|适用|不适用|无|有|是|否|空白)$/.test(t)) {
        c.modelRowStyle = 'center'; c.cls = ((c.cls || '') + ' center').trim(); c.cmpShared = true;
      } else {
        c.modelRowStyle = 'bullet'; c.cls = ((c.cls || '') + ' cell-bullet').trim();
      }
    };
    const modelOf = (cell) => {
      const label = plainOf(cell.text).replace(/[\s\u200b\u2060\u00ad]/g, '').toUpperCase();
      const ng = /737[-‐‑–—]?NG/.test(label), eight = /737[-‐‑–—]?(?:8(?![0-9])|MAX)/.test(label);
      return ng === eight ? null : ng ? 'NG' : '8';
    };
    const modelHdr = parsed.find(r => /hdr/.test(r.cls) && r.cells.some(c => modelOf(c) === 'NG') && r.cells.some(c => modelOf(c) === '8'));
    const modelCells = modelHdr ? modelHdr.cells.filter(c => c.colspan === 1 && modelOf(c)) : [];
    const modelOn = modelCells.length >= 2;
    const modelCols = new Set(modelOn ? modelCells.map(c => startCol[parsed.indexOf(modelHdr)][modelHdr.cells.indexOf(c)]) : []);
    const sameCols = new Set(); if (modelOn) modelHdr.cells.forEach((c, k) => { if (c.colspan === 1 && /^两型相同$/.test(plainOf(c.text).replace(/\s+/g, ''))) sameCols.add(startCol[parsed.indexOf(modelHdr)][k]); });
    if (modelOn) parsed.forEach((r, ri) => { if (/hdr|note|premise|warn/.test(r.cls)) return;
      r.cells.forEach((c, k) => { const col = startCol[ri][k]; if (!segsOf(c).length || /(^|\s)(center|nodot)(\s|$)/.test(c.cls || '')) return;
        if (c.colspan === 1 && (sameCols.has(col) || modelCols.has(col))) {
          c.modelRowStyle = isSingleVal(c) ? 'center' : 'bullet';
        } else if (col >= 1 && c.colspan >= 2) {
          let hitsModel = false; for (let j = col; j < col + c.colspan; j++) if (modelCols.has(j)) { hitsModel = true; break; }
          if (hitsModel) {
            if (isSingleVal(c)) { c.modelRowStyle = 'center'; c.cls = ((c.cls || '') + ' center').trim(); c.cmpShared = true; }
            else { c.modelRowStyle = 'bullet'; if (!/(^|\s)cell-bullet(\s|$)/.test(c.cls || '')) c.cls = ((c.cls || '') + ' cell-bullet').trim(); }
          }
        } }); });
    { const hrC = parsed.find(r => r.cls.includes('hdr'));
      if (hrC && !process.env.NO_CMP && hrC.cells.every(c => c.colspan === 1) && hrC.cells.length >= 3 && !/(^|\s)no-cmp(\s|$)/.test(hrC.cells[0].cls || '')) {
        const vh0 = hrC.cells.slice(1);
        const tyCols = hrC === modelHdr ? modelCells : [];
        const typeH = tyCols.length >= 2;
        /* 并列方式：变体列表头（去括注）全部同前缀或同后缀（≥ 2 字），如「A/P 复飞 | F/D 复飞 | 单发 F/D 复飞」；「VIS 要求 | RVR 要求 | 机组 / 设备附加条件」不算 */
        const hn = vh0.map(c => plainOf(c.text).replace(/[（(][^）)]*[）)]/g, '').trim());
        const affix = hn.length >= 2 && (hn.every(x => x.length >= 3 && x.slice(-2) === hn[0].slice(-2)) || hn.every(x => x.length >= 3 && x.slice(0, 2) === hn[0].slice(0, 2)));
        const vh = typeH ? tyCols : vh0;
        const body = parsed.filter(r => r !== hrC && !/hdr|note|premise|warn/.test(r.cls));
        const shared = body.some(r => r.cells.some((c, k) => startCol[parsed.indexOf(r)][k] >= 1 && c.colspan >= 2));
        if ((typeH || (shared && affix)) && body.length >= 2 && !serialTable(parsed, startCol)) {
          const longT = vh.some(c => /(^|\s)col-bullet(\s|$)/.test(c.cls || '')) || body.some(r => r.cells.some((c, k) => { if (startCol[parsed.indexOf(r)][k] < 1) return false;
            const sg = segsOf(c); return sg.length >= 3 || sg.some(x => /^[-–—]\s/.test(x)) || sg.slice(0, -1).some(x => /[：:]$/.test(x)); }));
          const strip = (t) => String(t || '').replace(/(^|\s)col-(center|bullet|plain|left)(?=\s|$)/g, ' ').trim();
          vh.forEach(c => {
            const authoredCenter = /(^|\s)col-center(\s|$)/.test(c.cls || '');
            const bullet = typeH || (!authoredCenter && longT);   // SD-255：两型列一律加点，表头 col-center 作废
            c.cls = (strip(c.cls) + (bullet ? ' col-bullet' : ' col-center')).trim();
          });
          body.forEach(r => r.cells.forEach((c, k) => { if (startCol[parsed.indexOf(r)][k] >= 1 && c.colspan >= 2 && !c.modelRowStyle) sharedMark(c); }));
          if (process.env.CMP_LOG) console.error('CMP', TBL_IDX, longT ? 'long' : 'short', vh.map(c => plainOf(c.text)).join(' | '));
        } else if (shared && !serialTable(parsed, startCol)) {
          /* SD-156（2026-10-06 用户，第 170 页减速板警告「抑制条件」）：「两列共有的内容」的表格都按对比原则——跨列的共有格去掉圆点、统一居中。
             不是机型对照 / 并列方式的表也适用（着陆 | 中断起飞、起飞 | 着陆、快速离机 | 紧急撤离……）；只动共有格，各列自己的加点 / 居中不变。
             跨列格不是「共有内容」的表（如 3.9 安保搜查、4.9 液压处置），首格标 no-cmp 排除。 */
          body.forEach(r => r.cells.forEach((c, k) => { if (startCol[parsed.indexOf(r)][k] >= 1 && c.colspan >= 2 && !c.modelRowStyle) sharedMark(c); }));
        }
        /* SD-188 ①（2026-10-15 用户，速查第 170 条减速板警告：「着陆和中断起飞共有的内容居中，各自有的靠左」；待改清单第 7 条）：
           有跨列共有格的表——共有格居中（上面已标），各列独有的文字格一律靠左（c.leftUniq，最终对齐判定优先于 SD-84 单句列居中）；
           纯数值 / 极短取值格（数字带单位、—、是 / 否）仍居中、不加点。DOC_SD188_OFF=1 关闭 */
        if (shared && body.length >= 2 && !serialTable(parsed, startCol) && !process.env.DOC_SD188_OFF) {
          const isVal = (c) => { const t = plainOf(c.text).replace(/\s+/g, '').replace(/[（(][^）)]*[）)]/g, '');   // 括注（「在地面」「压力高度」）不算文字：「2.0%（在地面）；2.5%（在空中）」按数值
            return !t || /^[—－\-–\/／无]$/.test(t) || /^(是|否|有|无|适用|不适用)$/.test(t)
              || (/\d/.test(t) && /^[\d.,:：;；~～+\-−–≤≥<>%()（）\/°×±℃℉a-zA-Z·]*$/.test(t)); };
          /* SD-204（2026-10-17 用户：刹车效应列「统一居中。这个为什么上一次提出以后也没有改？」）：源文件表头显式写了 col-center 的列，按标注整列居中，不被「独有格靠左」覆盖 */
          const srcCtr = new Set(); { const hm0 = String(html).match(/<tr class="hdr">([\s\S]*?)<\/tr>/); let col0 = 0;
            if (hm0) for (const m0 of hm0[1].matchAll(/<th([^>]*)>([\s\S]*?)<\/th>/g)) { const cs0 = +((m0[1].match(/colspan="(\d+)"/) || [0, 1])[1]); if (/(^|\s)col-center(\s|$)/.test((m0[1].match(/class="([^"]*)"/) || [0, ''])[1]) && !/737/.test(m0[2])) for (let q = 0; q < cs0; q++) srcCtr.add(col0 + q); col0 += cs0; } }
          /* SD-215（2026-11-15 用户，2.6.3 下降率表：「形态为什么没有居中？」）：共有格表里非首列的短值列——本列跨 1 列的正文格全部单段、≤ 10 字宽（半角算半个）、至少 2 格非空，
             表头没标 col-left（与 App K7 的 td.vc 同口径）——是取值 / 子标签列（光洁 / 减速板、喊话 / 补充简令），整列居中不加点，不按「独有文字格靠左」处理。DOC_SD215_OFF=1 关闭 */
          const shortCol = new Set(); if (!process.env.DOC_SD215_OFF) { const by = new Map(), wl = t => [...String(t).replace(/\s/g, '')].reduce((n, ch) => n + (ch.charCodeAt(0) < 256 ? .5 : 1), 0);
            body.forEach(r => r.cells.forEach((c, k) => { const sc = startCol[parsed.indexOf(r)][k]; if (sc < 1 || c.colspan !== 1) return; if (!by.has(sc)) by.set(sc, []); by.get(sc).push(c); }));
            for (const [sc, cs] of by) { const tx = cs.map(c => plainOf(c.text)), hc = hrC.cells[sc];
              if (cs.every(c => segsOf(c).length <= 1) && tx.every(t => wl(t) <= 10) && tx.filter(Boolean).length >= 2 && !(hc && /(^|\s)col-left(\s|$)/.test(hc.cls || ''))) shortCol.add(sc); } }
          body.forEach(r => r.cells.forEach((c, k) => { if (startCol[parsed.indexOf(r)][k] < 1 || c.colspan !== 1 || c.cmpShared || c.modelRowStyle) return;   // SD-255：两型列 / 两型相同列按上面判定
            if (srcCtr.has(startCol[parsed.indexOf(r)][k]) || shortCol.has(startCol[parsed.indexOf(r)][k])) { if (plainOf(c.text).trim()) { c.cls = ((c.cls || '') + ' center nodot').trim(); c.cmpShared = true; } return; }
            if (isVal(c)) { if (plainOf(c.text).trim()) { c.cls = ((c.cls || '') + ' center nodot').trim(); c.cmpShared = true; } }
            else c.leftUniq = true; }));
        } } }
    /* SD-192 / SD-272：非 no-share、非序号表的 ≥ 3 列多列表（含首格 no-cmp 或表头含跨列 th 如 1.4 14 三种复飞），
       从第二列起跨两列以上的共有格统一走 sharedMark(c)（长文字靠左加点，单一数值 / 极短状态词居中无点）。
       跨列格确实不是共有内容的表（3.2 运行类别、3.8 安保搜查、4.14 液压处置）首格标 no-share 排除。DOC_NOSHARE_OFF=1 关闭 */
    { const hrN = parsed.find(r => r.cls.includes('hdr'));
      const nColsN = hrN ? hrN.cells.reduce((a, c) => a + (c.colspan || 1), 0) : 0;
      if (hrN && !process.env.DOC_NOSHARE_OFF && nColsN >= 3 && !/(^|\s)no-share(\s|$)/.test(hrN.cells[0].cls || '') && !serialTable(parsed, startCol)) {
        parsed.forEach((r, ri) => { if (/hdr|note|premise|warn/.test(r.cls)) return;
          r.cells.forEach((c, k) => { if (startCol[ri][k] >= 1 && c.colspan >= 2 && !c.cmpShared && !c.modelRowStyle && !/(^|\s)cell-bullet(\s|$)/.test(c.cls || '')) sharedMark(c); }); }); } }
    /* SD-268：两型对比表跨两型列合并的共有格已在上方按 isSingleVal 判定，此处仅兜底未命中的两型跨列格 */
    if (modelOn) parsed.forEach((r, ri) => { if (/hdr|note|premise|warn/.test(r.cls)) return;
      r.cells.forEach((c, k) => { const col = startCol[ri][k]; if (col < 1 || c.colspan < 2 || c.cmpShared || c.modelRowStyle) return;
        for (let j = col; j < col + c.colspan; j++) if (modelCols.has(j)) { sharedMark(c); return; } }); });
    /* SD-188 ②（2026-10-15 用户，速查第 41 页「F/D 指令杆再现后」：「只有两列那第二列就靠左前面加小圆点」；待改清单第 12、14 条）：
       只有两列的表，第二列整列靠左加点（单句格也加点）；序号表（首列 ①② / 1、2）除外——第二列靠左、不另加点；
       并列对照表（parallel，如 PF | PM）两列都加点。DOC_SD188_OFF=1 关闭 */
    { const hr2 = parsed.find(r => r.cls.includes('hdr'));
      if (hr2 && !process.env.DOC_SD188_OFF && hr2.cells.length === 2 && hr2.cells.every(c => (c.colspan || 1) === 1) && !serialTable(parsed, startCol)
          && !/(^|\s)no-cmp(\s|$)/.test(hr2.cells[0].cls || '')
          && !/(^|\s)col-center(\s|$)/.test(hr2.cells[1].cls || '')) {   // 1019R6（记录第 47 条，B10 ② 例外）：第二列表头显式标 col-center 的取值 / 等级标签列整列居中、不加点   // SD-198：首列表头标 no-cmp 的同类并列两列表（如 1.13 A-1 系统 A ｜ 系统 B）不自动加点，按表头 col-center 整列居中
        const setB = (hc) => { hc.cls = (String(hc.cls || '').replace(/(^|\s)col-(center|plain|left)(?=\s|$)/g, ' ') + ' col-bullet').trim(); };
        /* 第 95 条（用户 2026-10-20，速查 55 页增压数据「数值这一列去掉前面小圆点，统一居中」）：第二列全是取值（数值 + 单位，可带 ≤ / > / 约 与短括注）→ 整列居中不加点 */
        const valC = (c) => { let s = plainOf(String(c.text || '')).replace(/\s+/g, '').replace(/（[^）]{0,14}）|\([^)]{0,14}\)/g, '').replace(/^(约|至少|不少于|不超过|最多|最少|小于|大于)/, '');
          return !!s && /\d/.test(s) && /^[\d.,:：;；~～+\-−–≤≥<>%\/°×±℃a-zA-Z·→]*$/.test(s); };
        const body2 = parsed.filter(r => !/hdr|note|premise|warn/.test(r.cls) && r.cells.length === 2 && plainOf(String(r.cells[1].text || '')).trim());
        if (!parTbl && body2.length >= 2 && body2.every(r => valC(r.cells[1]))) hr2.cells[1].cls = (String(hr2.cells[1].cls || '') + ' col-center').trim();
        else { setB(hr2.cells[1]); if (parTbl) setB(hr2.cells[0]); } } }
    /* SD-204（2026-10-17 用户：「整个表格的第一列是不可能靠左前面加小圆点的，为什么这张图上的表格逻辑完全没有筛选出来？」）：
       首列一律不加点、不靠左——源文件里首列的 col-bullet / cell-bullet 标注作废（并列对照表 parallel 两列都是内容，除外）。check_src 同时报错 */
    if (!parTbl) { const hrF = parsed.find(r => r.cls.includes('hdr'));
      if (hrF) hrF.cells[0].cls = String(hrF.cells[0].cls || '').replace(/(^|\s)col-(bullet|left)(?=\s|$)/g, ' ').trim();
      parsed.forEach((r, ri) => r.cells.forEach((c, ck) => { if (startCol[ri][ck] === 0) c.cls = String(c.cls || '').replace(/(^|\s)cell-bullet(?=\s|$)/g, ' ').trim(); })); }
    /* SD-102 句子列自动加点、时机类列居中（2026-10-01 用户，速查第 5、6、7、53、65、74、83、85、93、99、108、124 条等：
       「说明 / 条件 / 限制 / 定义」这类列「统一靠左，前面加小圆点」；「时机 / 总则 / 类别」列「整体居中」）：
       表头没有显式 col-* 标注时，非首列表头属下列说明类、且六成以上的格是句子（≥ 约 6 字或带句读）→ 视作 col-bullet；
       全是短语 / 取值的列不动（SD-84：短语、单个词居中不加点）。非首列表头为「时机 / 宣布时机 / 总则 / 类别」→ 视作 col-center。
       序号表（首列全是 ①② / 1、2）不自动加点。 */
    { const DESC = /^(说明|具体说明|条件|触发条件|限制|限值|条件 \/ 限值|定义|处置|处置流程|措施|要求|具体要求|内容|具体内容|描述|工作逻辑|控制逻辑|功能|作用|现象|结果|数值|标准|备注|原因|原理|工作原理|要点|注意事项|适用范围|逻辑|方法|做法|操作|动作|含义|影响|后果)$/;
      const CENTERH = /^(时机|宣布时机|总则|类别)$/;
      const hr0 = parsed.find(r => r.cls.includes('hdr'));
      const serial0 = serialTable(parsed, startCol);
      if (hr0 && !process.env.NO_AUTO_COLS) { const hri0 = parsed.indexOf(hr0);
        /* 1020R1（用户 2026-10-20，速查「双向无线电失效」时间列、「安保检查」定义列：「去掉小圆点整列居中」；同 2026-09-30「定义……只需要把这个定义居中」）：
           三列及以上的表（两型对比表 no-cmp 除外），非首列每格都只有一项（无 <br> 分行、无「- / • / ①」分项）→ 整列居中、不加点；
           表头手工标注（col-bullet / col-left / col-plain / col-center）一律照标注。两列表仍按 SD-188 ②；有跨列共有格的表按 SD-188 ① */
        const nC0 = hr0.cells.reduce((a0, c0) => a0 + (c0.colspan || 1), 0);
        const hasShared0 = parsed.some(r => !/hdr|note|premise|warn/.test(r.cls) && r.cells.some((c, ck) => (c.colspan || 1) >= 2));
        if (nC0 >= 3 && !hasShared0 && !/(^|\s)(no-cmp|no-share)(\s|$)/.test(hr0.cells[0].cls || '') && !serialTable(parsed, startCol)) {
          hr0.cells.forEach((hc, hk) => { const col = startCol[hri0][hk];
            if (hc.colspan !== 1 || col === 0 || /(^|\s)col-(center|bullet|plain|left)(\s|$)/.test(hc.cls || '')) return;   // 源文件手工标注优先（col-bullet 不改）
            let n0 = 0, multi = false, longS = false;
            parsed.forEach((r, ri) => { if (/hdr|note|premise|warn/.test(r.cls)) return;
              r.cells.forEach((c, k) => { if (startCol[ri][k] !== col || c.colspan !== 1) return;
                const raw = String(c.text || ''); const t = plainOf(raw).replace(/\s+/g, '');
                if (!t || /^[—－\-–\/／无空×✕✓√?？…（）()]*$/.test(t)) return;
                n0++;
                if (t.replace(/（[^）]{0,12}）/g, '').length >= 15) longS = true;   // 第 91 条（用户 2026-10-20）：长句（≥ 15 字，短括注不计）
                if (/<br\s*\/?>/i.test(raw) || /(^|\n)\s*(- |• |[①-⑳])/.test(raw.replace(/<[^>]+>/g, '')) || /<img\b/i.test(raw)) multi = true;
                /* SD-262（2026-11-19 用户，3.2.6「解决的问题这一列去掉前面的小圆点统一居中」）：一项 = 格内不分行；格中间的「。」不再算多项，\n                   「；」只有在加点列里真会拆成两个以上圆点（每段约 6 字以上）时才算（原第 124 条口径） */
                { const pp = splitOut(raw, /[；;]/); if (pp && pp.length >= 2 && pp.every(y => pv(String(y).replace(/[；;，,。]/g, '')) >= 12)) multi = true; } }); });   // 第 124 条：格内「；」分项或两句以上（中间有句号）也算多项
            /* 第 91 / 92 条（用户 2026-10-20「凡是长句列，不论表头，都改成靠左加点；用户点名的『时间』『定义』照旧居中」）：
               列里有长句 → 整列靠左加点（B03），不看表头；只有全是短值 / 短句的单项列才居中（B38）。用户点名居中的列在源文件显式标 col-center */
            /* 第 124 条（用户 2026-10-21 选 B）：整列每格只有一项（无 <br>、无分项符号、格中间无「。」「；」）→ 居中不加点，不论字数；
               机型列（表头含 737 / 仅 / 两型）仍按原规则（长句靠左加点） */
            const typeCol = /737|仅|两型/.test(plainOf(hc.text));
            if (n0 >= 1 && !multi && !typeCol) hc.cls = (String(hc.cls || '').replace(/(^|\s)col-bullet(?=\s|$)/g, ' ') + ' col-center single-col').trim();
            else if (n0 >= 1 && longS) hc.cls = (String(hc.cls || '').replace(/(^|\s)col-(center|plain)(?=\s|$)/g, ' ') + ' col-bullet long-col').trim();
            else if (n0 >= 1 && !multi) hc.cls = (String(hc.cls || '').replace(/(^|\s)col-bullet(?=\s|$)/g, ' ') + ' col-center single-col').trim(); }); }
        hr0.cells.forEach((hc, hk) => { const col = startCol[hri0][hk];
          if (hc.colspan !== 1 || col === 0 || /(^|\s)col-(center|bullet|plain|left)(\s|$)/.test(hc.cls || '')) return;
          const hp = plainOf(hc.text).replace(/\s+/g, ' ');
          if (CENTERH.test(hp)) { hc.cls = ((hc.cls || '') + ' col-center').trim(); return; }
          const descH = DESC.test(hp) || /(条件|要求|说明|逻辑|措施|处置|要点|内容)$/.test(hp);   // 表头以这些词结尾的复合词也算（「触发推力条件」「供氧要求」）
          if (serial0) return;   // 2026-10-04 用户（第 33 页「允许差值」）：表头不在名单里、但六成以上是句子的列，同样整列加点
          const cs = [];
          parsed.forEach((r, ri) => { if (/hdr|note|premise|warn/.test(r.cls)) return;
            r.cells.forEach((c, k) => { if (startCol[ri][k] === col && c.colspan === 1) { const t = plainOf(c.text).replace(/\s+/g, '');
              if (t && !/^[—－\-–\/／无空×✕✓√?？…（）()]*$/.test(t)) cs.push(t); } }); });
          const sent = /说明$/.test(hp) ? cs.filter(t => pv(t) >= 12 || /[，。；、]/.test(t))   // 「说明」列（SD-103 补，用户：「如果是说明列，那这一列是可以靠左加小黑点的」）：短说明也算句子
            : descH ? cs.filter(t => pv(t) >= 30 || /[，。；]/.test(t)) : cs.filter(t => /[，。；]/.test(t) && pv(t) >= 24);   // 表头不在名单里的列：必须带句读且约 12 字以上才算句子（短语、名称、数值不算）   // 句子：带逗号 / 分号 / 句号，或约 15 字以上；「230kt」「离地 35ft → 起落架收上」这类取值 / 分界不算（2026-10-01 用户，第 25、27、54 页）
          if (cs.length >= 2 && sent.length >= 0.6 * cs.length) { hc.cls = ((hc.cls || '') + ' col-bullet').trim(); if (!descH && process.env.NEWB_LOG && !PROBE) console.error('NEWBULLET\t' + TBL_IDX + '\t' + hp + '\t' + cs[0].slice(0, 24)); } }); } }
    /* 不分条的列（2026-09-30 用户，速查区第 23 条：「定义……根本不需要加圆点，只需要把这个定义居中」）：
       表头显式 col-center 的列、表头为「定义 / 含义 / 释义 / 概念」的列——一格就是一个完整概念，不拆 */
    const noSemCols = new Set(), bulletCols = new Set(), brOnlyCols = new Set();   // 表头 class="col-bullet"：整列每格按项加「•」（SD-84 显式标注）
    { const hr = parsed.find(r => r.cls.includes('hdr'));
      if (hr) { const hri = parsed.indexOf(hr);
        hr.cells.forEach((hc, hk) => { if (hc.colspan !== 1) return;
          if (/(^|\s)col-center(\s|$)/.test(hc.cls || '') || (/^(定义|含义|释义|概念)$/.test(plainOf(hc.text).replace(/\s+/g, '')) && !/(^|\s)col-bullet(\s|$)/.test(hc.cls || '')))
            noSemCols.add(startCol[hri][hk]);
          if (/(^|\s)col-plain(\s|$)/.test(hc.cls || '')) { bulletCols.add(startCol[hri][hk]); brOnlyCols.add(startCol[hri][hk]); }   // col-plain（2026-10-03 改）：不按「；」拆句；一格里按换行分开的 ≥ 2 条要点照常加点，单句不加（SD-120）
          if (/(^|\s)col-bullet(\s|$)/.test(hc.cls || '')) bulletCols.add(startCol[hri][hk]); }); } }
    /* SD-255：两型列整列按项加点（不论表头 col-center / 无标注）；「两型相同」列居中不加点（顾问裁定） */
    if (modelOn) { const hrM = parsed.indexOf(modelHdr);
      modelHdr.cells.forEach((hc, hk) => { const col = startCol[hrM][hk]; if (hc.colspan !== 1) return;
        if (modelCols.has(col)) { bulletCols.add(col); noSemCols.delete(col); hc.cls = (String(hc.cls || '').replace(/(^|\s)col-(center|left)(?=\s|$)/g, ' ') + (/(^|\s)col-(bullet|plain)(\s|$)/.test(hc.cls || '') ? '' : ' col-bullet')).trim(); }
        else if (sameCols.has(col)) { bulletCols.delete(col); brOnlyCols.delete(col); noSemCols.add(col); hc.cls = (String(hc.cls || '').replace(/(^|\s)col-(bullet|plain|left)(?=\s|$)/g, ' ') + ' col-center').trim(); } }); }
    /* 单句不加点（用户 2026-10-03）：除父子关系外，单独一句话前不加小圆点。按整列判断——加点列里每格都只有一句：整列改居中、不加点；
       有多条的列仍靠左，其中的单句格不加点、文字与圆点项文字对齐（见下方 MK_Q） */
    const itemsOf = (t) => { const s1 = String(t).split(/<br\s*\/?>/).filter(x => plainOf(x));
      if (s1.length !== 1) return s1.length;
      const pp = splitOut(s1[0], /[；;]/); return pp && pp.length >= 2 && pp.every(y => pv(String(y).replace(/[；;，,。]/g, '')) >= 12) ? pp.length : 1; };
    /* SD-150（2026-10-06 用户，第 31 页「触发条件」：「去掉前面的小圆点，内容整体居中」）：整列每格都只有一条的加点列，整列去点、居中。
       只开「整列」这一种；混合列里的单句仍随整列加点（SD-127 不变）。DOC_KEEP_SINGLEDOT=1 可关 */
    if (process.env.DOC_SINGLE_NODOT) {   // SD-150 撤回为按表指定（2026-10-06：1.2 B-1 要去点居中、1.3 B-3 要加点靠左，同类列两种要求，改在源文件表头标 col-center） const hr = parsed.find(r => r.cls.includes('hdr')), hri = hr ? parsed.indexOf(hr) : -1;
      for (const col of [...bulletCols]) {
        const cs = []; parsed.forEach((r, ri) => { if (/hdr|note|premise|warn/.test(r.cls)) return;
          r.cells.forEach((c, k) => { if (startCol[ri][k] === col && c.colspan === 1 && !c.head && plainOf(c.text) && !/^[—－\-–\/／无空]$/.test(plainOf(c.text))) cs.push(c); }); });
        if (cs.length && cs.every(c => itemsOf(c.text) <= 1 && (process.env.DOC_SINGLE_NODOT || pv(plainOf(c.text)) <= 80))) {   // SD-150：全书只对每格约 40 字以内的短单条列生效（长句单条居中读起来不顺，第 7 页工作逻辑）
          bulletCols.delete(col); noSemCols.add(col);
          if (hr) hr.cells.forEach((hc, hk) => { if (startCol[hri][hk] === col) hc.cls = (String(hc.cls || '').replace(/(^|\s)col-(bullet|plain|left)(?=\s|$)/g, ' ') + ' col-center').trim(); });
        } } }
    /* 序号表不自动加点（2026-10-01 用户，1.2 A-1：「前面有序号标注的这一列时，后面的内容前面是不需要加小圆点的」）：
       首列每个数据格都是序号（①～⑳ / 1～99）的表，序号已经编了项，其余列不再自动分条加「•」；表头显式 col-bullet 的列除外（用户点名要加点的）。 */
    const serialTbl = serialTable(parsed, startCol);
    /* M15-L005（2026-10-04）：序号表里标 col-plain 的列，整列都是单句时不加点（F13 / B4）；有一格 ≥ 2 条要点的，整列照常加点（SD-127） */
    /* 2026-10-11 用户（速查慢车表「飞行状态，无其他慢车触发条件」两型共有格）：显式 <td class="center"> 的跨列格按两型共有格处理——居中、不加点、不分层 */
    parsed.forEach(r => { if (/hdr/.test(r.cls)) return; r.cells.forEach(c => { if ((/(^|\s)center(\s|$)/.test(c.cls || '') && (c.colspan || 1) >= 2) || /(^|\s)nodot(\s|$)/.test(c.cls || '')) c.cmpShared = true; }); });   // 2026-10-11：<td class="center nodot"> 单格居中去点（速查收起落架超速）
    if (serialTbl) brOnlyCols.forEach(col => { if (bulletCols.has(col) && !parsed.some((r, ri) => !/hdr|note|premise|warn/.test(r.cls) && r.cells.some((c, k) => startCol[ri][k] === col && c.colspan === 1 && String(c.text).split(/<br\s*\/?>/).filter(x => plainOf(x)).length >= 2))) {
      bulletCols.delete(col); if (process.env.NUM_LOG) console.error('PLAIN-SINGLE', TBL_IDX, col); } });
    parsed.forEach((r, ri) => {
      if (/hdr|note|premise|warn/.test(r.cls)) return;
      r.cells.forEach((c, k) => {
        if (c.modelRowStyle === 'center' || c.head || (startCol[ri][k] === 0 && !/(^|\s)cell-bullet(\s|$)/.test(c.cls || '') && !(parTbl && bulletCols.has(0))) || (noSemCols.has(startCol[ri][k]) && !/(^|\s)cell-bullet(\s|$)/.test(c.cls || '')) || c.cmpShared) return;   // cell-bullet 跨列格从首列开始也分条（速查 43 高度表说明行）
        if (serialTbl && !bulletCols.has(startCol[ri][k]) && String(c.text).split(/<br\s*\/?>/).filter(x => plainOf(x)).length < 2) return;   // 序号只编行：一格 ≥ 2 条并列要点仍分条加点（用户 2026-10-03 评估第 2 条）
        if ((bulletCols.has(startCol[ri][k]) && c.colspan === 1) || /(^|\s)cell-bullet(\s|$)/.test(c.cls || '')) {   // 显式整列加点：每段按「；」拆项（各 ≥ 约 6 字），延续句悬挂对齐
          const s1 = String(c.text).split(/<br\s*\/?>/).filter(x => plainOf(x));
          const p1 = plainOf(c.text).replace(/\s+/g, '');
          if (!s1.length || /^[—－\-–\/／空×✕✓√?？…（）()]*$/.test(p1)) return;
          if (!(/(^|\s)cell-bullet(\s|$)/.test(c.cls || '') && !s1.some(x => /^[①-⑳]/.test(plainOf(x)))) && s1.some(x => STRUCT.test(plainOf(x)) && !/^\s*[-–—]\s+/.test(plainOf(x)) && !/^注[：:]/.test(plainOf(x)))) {   // SD-209：显式 cell-bullet 的格，「第 N 步：」这类结构前缀不再免加点（速查 508「第 5 步」）；真正的 ①② 编号格仍整体不动
            /* SD-180 补（2026-10-14 校对，4.3「② 评估是否脱离跑道：」）：已有 ①② 编号的格整体不动，但源文件写的「- 」分项仍要转成「–」缩进，否则原样印出连字符 */
            if (s1.some(x => /^\s*[-–—]\s+/.test(plainOf(x)))) c.text = s1.map(x => /^\s*[-–—]\s+/.test(plainOf(x)) ? MK_C + x.replace(/^\s*[-–—]\s+/, '') : x).join('<br>');
            return; }
          const out1 = [];
          const allDash = s1.length >= 2 && s1.every(x => /^\s*[-–—]\s+/.test(plainOf(x)));   // 整格都是「- 」：并列列表，排「•」（不是子项）
          if (allDash) { c.text = s1.map(x => MK_B + x.replace(/^\s*[-–—]\s+/, '')).join('<br>'); return; }
          s1.forEach((x, xi) => { const pp = splitOut(x, /[；;]/);
            const pieces = pp && pp.length >= 2 && !/(^|\s)cell-bullet(\s|$)/.test(c.cls || '') && !brOnlyCols.has(startCol[ri][k]) && pp.every(y => pv(String(y).replace(/[；;，,。]/g, '')) >= 12) ? pp : [x];   // 单格加点（cell-bullet）只按 <br> 分项：「最低标准：……；……」带标签的段落是一项（速查 125）
            if (/^\s*[-–—]\s+/.test(plainOf(x))) { out1.push(MK_C + MK_C + x.replace(/^\s*[-–—]\s+/, '')); return; }
            if (/^注[：:]/.test(plainOf(x))) { out1.push(MK_Q + x); return; }   // 加点列里的「注：」行：不加点，缩进与圆点项文字对齐（速查 125，2026-10-03）   // 源文件「- 」子项 → 「–」子项
            pieces.forEach(y => out1.push(((xi > 0 || out1.length) && CONT.test(plainOf(y)) ? MK_Q : MK_B) + y)); });
          if (process.env.DOC_SINGLE_NODOT && out1.length === 1 && out1[0].startsWith(MK_B)) out1[0] = MK_Q + out1[0].slice(MK_B.length);   // 单句不加点，缩进与圆点项文字对齐
          c.text = out1.join('<br>'); return;
        }
        const segs = String(c.text).split(/<br\s*\/?>/).filter(x => plainOf(x));
        /* 连写的步骤（2026-09-30 全书复审）：一段里「（引语：）① …；② …；③ …」依次编号 → 引语一行，每步另起一行、悬挂对齐；
           「① … → ② …」箭头串联的是顺序链，保持一行 */
        { let changed = false;
          const out0 = [];
          for (const sg of String(c.text).split(/<br\s*\/?>/)) {
            const pl = plainOf(sg), nums = pl.match(/[①-⑳]/g) || [];
            const seq = nums.length >= 2 && nums[0] === '①' && nums.every((x, i) => x.charCodeAt(0) === 0x2460 + i);
            if (!seq || /→\s*[②-⑳]/.test(pl) || pl.length < 40) { out0.push(sg); continue; }
            const cut = [], re2 = /[①-⑳]/g; let m;
            // 在标签外找每个圈码的位置
            let depth = 0; for (let i = 0; i < sg.length; i++) { const ch = sg[i];
              if (ch === '<') { const j = sg.indexOf('>', i); if (j < 0) break; i = j; continue; }
              if (/[①-⑳]/.test(ch)) cut.push(i); }
            if (cut.length !== nums.length) { out0.push(sg); continue; }
            const pieces = []; let prev = 0;
            for (const ci of cut) { if (ci > prev) pieces.push(sg.slice(prev, ci)); prev = ci; }
            pieces.push(sg.slice(prev));
            const ok = pieces.every(balanced) && pieces.slice(cut[0] > 0 ? 1 : 0).every(x => plainOf(x).length >= 6);   // 每段标签成对，每步至少几个字
            if (!ok) { out0.push(sg); continue; }
            const hasIntro = cut[0] > 0 && plainOf(pieces[0]);
            if (hasIntro) out0.push(MK_P + pieces[0].trimEnd());
            pieces.slice(hasIntro ? 1 : (cut[0] > 0 ? 1 : 0)).forEach(x => out0.push((hasIntro ? MK_N : '') + x.trim()));
            changed = true;
          }
          if (changed) { c.text = out0.join('<br>'); return; }
        }
        /* 源文件用「- 」写的子项（接在一句话之后）：统一排成「引语 + – 子项」，不再原样印出连字符 */
        const DASH = /^\s*[-–—]\s+/;
        if (segs.length >= 2 && segs.every(x => DASH.test(plainOf(x)))) {   // 整格每段都以「- 」开头：就是分条列表，排成「•」
          c.text = segs.map(x => MK_B + x.replace(/^\s*[-–—]\s+/, '')).join('<br>'); return;
        }
        if (segs.length >= 2 && !DASH.test(plainOf(segs[0])) && segs.slice(1).some(x => DASH.test(plainOf(x)))) {
          c.text = segs.map(x => DASH.test(plainOf(x)) ? MK_C + x.replace(/^\s*[-–—]\s+/, '') : MK_P + x).join('<br>'); return;
        }
        if (!segs.length || segs.some(s0 => STRUCT.test(plainOf(s0)))) return;
        /* 引语段 + 子项段（2026-09-30 用户，速查区第 54 条：「……超出以下任意限制：」前面加圆点，下面各限制加短线）：
           首段以「：」结尾、后面 ≥ 2 段，且后面各段都不再以「：」结尾、不是延续句 → 「• 引语」+「– 子项」 */
        if (segs.length >= 3 && /[：:]$/.test(plainOf(segs[0])) && pv(segs[0]) >= 4
            && segs.slice(1).every(x => !/[：:]$/.test(plainOf(x)) && !CONT.test(plainOf(x)))) {
          const nk = kidCount(segs.slice(1));
          c.text = [MK_B + segs[0], ...segs.slice(1).map((x, xi) => (xi < nk ? MK_C + MK_C : MK_B) + x)].join('<br>'); return;
        }
        /* 引语不在第一段（2026-09-30 用户，速查第 6 条「一直显示，直至出现下列情况之一：」后三个选项应为短线）：
           格内任一段以「：」结尾且后面至少 2 段 → 该段为「• 引语」，其后到下一个引语之前的各段为「– 子项」；第一个引语之前的段各为「•」 */
        { const colonIdx = segs.map((x, xi) => /[：:]$/.test(plainOf(x)) && pv(x) >= 4 ? xi : -1).filter(xi => xi >= 0);
          const CONT2 = /^(但|但是|因此|所以|即|其中|否则|此时|然后|随后|→)/;
          if (colonIdx.length && colonIdx[colonIdx.length - 1] < segs.length - 1) {
            const ok = colonIdx.every((ci0, k0) => { const end = k0 + 1 < colonIdx.length ? colonIdx[k0 + 1] : segs.length;
              const kids = segs.slice(ci0 + 1, end); return kids.length >= 2 && kids.every(x => !CONT2.test(plainOf(x))); });
            if (ok && (colonIdx[0] > 0 || colonIdx.length >= 2)) {   // 首段就是引语且有多个引语（「【737-NG】满足任一：… 【737-8】满足任一：…」）
              c.text = segs.map((x, xi) => (xi < colonIdx[0] || colonIdx.includes(xi) ? MK_B : MK_C + MK_C) + x).join('<br>'); return;
            }
          }
        }
        const items = [];
        for (const s0 of segs) {
          let ci = -1; { let dp = 0;   // 第一个不在括号、不在标签里的冒号
            for (let i = 0; i < s0.length; i++) { const ch = s0[i];
              if (ch === '<') { const j = s0.indexOf('>', i); if (j < 0) break; i = j; continue; }
              if (/[（(]/.test(ch)) dp++; else if (/[）)]/.test(ch)) dp = Math.max(0, dp - 1);
              else if (dp === 0 && /[：:]/.test(ch)) { ci = i; break; } } }
          if (ci > 0) {
            const head = s0.slice(0, ci + 1), rest = s0.slice(ci + 1), hp = plainOf(head);
            const kids = balanced(head) && balanced(rest) ? splitOut(rest, /[；;]/) : null;
            /* SD-180 补（2026-10-13，速查 42「机械卡槽」）：「标签甲：内容；标签乙：内容」是并列的两个小标题项，不是「引语：子项；子项」——
               分项里（第二项起）又以「≤ 32 字标签：」开头的（4.10「最低安全高度高于 9000ft、低于 13000ft：」），按「；」拆成并列条目 */
            const pairLike = kids && kids.slice(1).some(x => /^[^：:，。；（(①-⑳]{2,32}[：:]/.test(plainOf(x).trim()) && !/^[①-⑳]/.test(plainOf(x).trim()));
            if (pairLike) { splitOut(s0, /[；;]/).forEach(x => items.push({ t: x, kind: 'item' })); continue; }
            if (kids && kids.length >= 2 && pv(hp) >= 4 && pv(hp) <= 60 && !/^注/.test(hp) && kids.every(x => pv(x) >= 6)) {
              items.push({ t: head, kind: 'intro', kids }); continue; }
          }
          const parts = splitOut(s0, /[；;]/);
          /* 整格 ≥ 约 35 字才按「；」拆（2026-09-30 用户，速查区第 34 条：两句短要求不加点） */
          if (parts && parts.length >= 2 && parts.every(x => pv(x) >= 20 && !CONT.test(plainOf(x))) && pv(s0) >= 70) { parts.forEach(x => items.push({ t: x, kind: 'item' })); continue; }
          items.push({ t: s0, kind: 'item' });
        }
        const parallel = items.length >= 2
          && items.slice(1).every(it => !CONT.test(plainOf(it.t)))
          && !(items[0].kind === 'item' && /[：:]$/.test(plainOf(items[0].t)))
          && items.every(it => it.kind === 'intro' || pv(it.t) >= 12)
          && items.some(it => it.kind === 'intro' || pv(it.t) > 20)
          && !items.every(it => it.kind === 'item' && /^【/.test(plainOf(it.t)));
        const hasIntro = items.some(it => it.kind === 'intro');
        if (!parallel && !hasIntro) return;
        const out = [];
        for (const it of items) {
          if (it.kind === 'intro') { const lone = items.length === 1;   // 格里只有一个「引语：子项；子项」：引语也加「•」（SD-93「一律」，M3-018 / 021）
            out.push((parallel || lone ? MK_B : MK_P) + it.t); it.kids.forEach(x => out.push((parallel || lone ? MK_C + MK_C : MK_C) + x)); }
          else out.push((parallel ? MK_B : '') + it.t);
        }
        c.text = out.join('<br>');
      });
    });
    /* SD-83 同列统一（2026-09-30 用户：「既然……都加了『原点』，那我建议前面的……也去加『原点』，这样整个一列就会统一」）：
       一列里只要有格子分条加了「•」，同列其余有实质内容的数据格也加「•」——整格作一项，首段加点，后续段悬挂对齐（\uE004）。
       占位格（— / 无 / ✓ 等）、已有 ①② / 编号 / 符号的格、跨列格、首列、表头与注解行不动。 */
    const colB = new Set(), colShort = new Set(), nB = new Map(), nPlain = new Map();
    parsed.forEach((r, ri) => { if (/hdr|note|premise|warn/.test(r.cls)) return;
      r.cells.forEach((c, k) => { if (c.colspan !== 1) return; const t = String(c.text), p1 = plainOf(t).replace(/\s+/g, '');
        const inc = (m) => m.set(startCol[ri][k], (m.get(startCol[ri][k]) || 0) + 1);
        if (t.includes(MK_B)) { colB.add(startCol[ri][k]); inc(nB); }
        else if (p1 && !/^[—－\-–\/／无空×✕✓√?？…（）()]*$/.test(p1)) { inc(nPlain);
          if (pv(t) < 12 && !/[。．]$/.test(p1)) colShort.add(startCol[ri][k]); } }); });   // 带句号的短句（「中断起飞。」）算句子，不算取值
    /* 有短词格的列：加点格已占多数（≥ 其余有内容的格）时，仍把句子格统一加点，短词格保持原样（1.7 A-1「探测系统」列）；否则整列不统一 */
    const shortKeep = new Set();
    colShort.forEach(k => { if ((nB.get(k) || 0) >= (nPlain.get(k) || 0) && (nB.get(k) || 0) >= 2) shortKeep.add(k); else colB.delete(k); });   // 有数值 / 短词格的列是「取值列」，不做同列统一（避免「• V2」「• 持续」）
    parsed.forEach((r, ri) => { if (/hdr|note|premise|warn/.test(r.cls)) return;
      r.cells.forEach((c, k) => {
        const col = startCol[ri][k], t = String(c.text);
        if (c.head || col === 0 || c.colspan !== 1 || !colB.has(col) || t.includes(MK_B)) return;
        if (t.includes(MK_P)) {   // 「引语 + – 子项」格在加点列里：引语改作「•」项，子项多缩一级，其余段悬挂对齐
          const segs3 = t.split(/<br\s*\/?>/);
          c.text = segs3.map((x, xi) => x.startsWith(MK_P) ? MK_B + x.slice(1) : x.startsWith(MK_N) || x.startsWith(MK_C + MK_C) ? x
            : x.startsWith(MK_C) ? MK_C + x
            : (plainOf(x) ? ((xi === 0 || !CONT.test(plainOf(x))) ? MK_B : MK_Q) + x : x)).join('<br>');   // 格内第一句、子项列表之后另起的一句，都作新的一项加点
          return;
        }
        if (/[\uE001-\uE006]/.test(t)) return;
        const segs = t.split(/<br\s*\/?>/).filter(x => plainOf(x));
        const p0 = plainOf(t).replace(/\s+/g, '');
        if (shortKeep.has(col) && pv(t) < 12 && !/[。．]$/.test(p0)) return;
        if (!segs.length || /^[—－\-–\/／空×✕✓√?？…（）()]*$/.test(p0)) return;
        /* 圈码步骤与普通句混在一格（「……满足以下之一：① … ② …」）：普通句各作「•」项，圈码步骤缩进在其下；整格全是圈码的列表不动 */
        const isNum = segs.map(s0 => /^[①-⑳]/.test(plainOf(s0)));
        if (segs.some(s0 => STRUCT.test(plainOf(s0)))) {
          if (!isNum.some(x => x) || isNum.every(x => x) || isNum[0] || segs.some((s0, i) => !isNum[i] && STRUCT.test(plainOf(s0)))) return;
          c.text = segs.map((s0, i) => (isNum[i] ? MK_N : (i === 0 || !CONT.test(plainOf(s0)) ? MK_B : MK_Q)) + s0).join('<br>'); return;
        }
        c.text = segs.map((s0, i) => (i === 0 || !CONT.test(plainOf(s0)) ? MK_B : MK_Q) + s0).join('<br>');   // 每段是一句并列的话，各自加点；「但 / 随后 / 且」开头的延续句悬挂对齐
        if (process.env.UNI_LOG && !PROBE) console.error('UNI\t' + p0.slice(0, 40));
      }); });
    /* 引语后的子项统一为「–」（全书复审）：「• ……：」后面紧跟的「•」项 / 悬挂段是它的子项，改成「–」缩进；
       到以「。」结尾的子项为止（其后另起的一句仍是「•」项），遇到已有的「–」子项、圈码步骤或下一个引语也停 */
    parsed.forEach((r) => { if (/hdr|note|premise|warn/.test(r.cls)) return;
      r.cells.forEach((c) => { const t = String(c.text); if (!t.includes(MK_B)) return;
        const ls = t.split(/<br\s*\/?>/); let ch = false;
        const isIntro = (x) => x.startsWith(MK_B) && /[：:]$/.test(plainOf(x)) && pv(x) >= 4;
        for (let i = 0; i < ls.length - 1; i++) { if (!isIntro(ls[i])) continue;
          let e = i + 1; while (e < ls.length && (ls[e].startsWith(MK_B) || ls[e].startsWith(MK_Q)) && !isIntro(ls[e])) e++;
          const nk = kidCount(ls.slice(i + 1, e));
          for (let j = i + 1; j < i + 1 + nk; j++) { ls[j] = MK_C + MK_C + ls[j].slice(1); ch = true; } }
        if (ch) c.text = ls.join('<br>'); }); });
    /* 一列里加了点的格如果每格都只有一项（一个「•」、没有子项），点就没有意义（用户第 25、52 条：单句 / 短语居中不加点）→ 整列撤点 */
    { const cells = new Map();
      parsed.forEach((r, ri) => { if (/hdr|note|premise|warn/.test(r.cls)) return;
        r.cells.forEach((c, k) => { if (c.colspan !== 1) return; const col = startCol[ri][k];
          if (!cells.has(col)) cells.set(col, []); cells.get(col).push(c); }); });
      cells.forEach((cs, col) => { if (bulletCols.has(col)) return;
        const marked = cs.filter(c => String(c.text).includes(MK_B));
        if (marked.length >= 2 && marked.every(c => (String(c.text).match(/\uE001/g) || []).length === 1 && !/[\uE002\uE003\uE004]/.test(String(c.text))))
          marked.forEach(c => { c.text = String(c.text).replace(/[\uE001]/g, ''); }); }); }
    /* B4（Muse M5-141 / 238 / 245 / 254 / 267 / 275，2026-10-01 用户同意）：序号表（首列全是 ①② / 1、2）其余列不加「•」——
       前面「同列统一」「长格按「；」分条」等步骤可能已加了点，这里统一去掉；表头显式 col-bullet 的列（用户点名）保留；「引语 + – 子项」层级不动 */
    { const serC = serialColOf(parsed, startCol), serB4 = serC >= 0;
      const multiCols = new Set(); parsed.forEach((r, ri) => r.cells.forEach((c, k) => { if ((String(c.text).match(/\uE001/g) || []).length >= 2) multiCols.add(startCol[ri][k]); }));   // 2026-10-03 用户：一列要加点就整列都加
      if (serB4) parsed.forEach((r, ri) => { if (/hdr|note|premise|warn/.test(r.cls)) return;
        r.cells.forEach((c, k) => { const col = startCol[ri][k]; if (col <= serC) return;   // 序号列及其左边的列不动；SD-140（2026-10-05 用户）：「有了序号就不要加小圆点」——取代原先 col-bullet / 一格多条 / 一列有点整列加的例外
          /* 序号表里的父子层级（2026-10-03，4.21 空速不可靠第 ④ 步）：步骤编号已是标记，父项不加「•」（仍加粗），子项「–」照旧 */
          { const ls = String(c.text).split(/<br\s*\/?>/);
            if ((String(c.text).match(/\uE001/g) || []).length === 1 && /[\uE002]/.test(String(c.text))) {
              const i0 = ls.findIndex(x => x.startsWith('\uE001'));
              if (i0 >= 0 && i0 + 1 < ls.length && ls[i0 + 1].startsWith('\uE002')) { ls[i0] = '\uE003' + ls[i0].slice(1); c.text = ls.join('<br>'); return; } } }
          const t = String(c.text); if (!/[\uE001\uE004]/.test(t)) return;
          c.text = t.split(/<br\s*\/?>/).map((x, xi, a) => x.startsWith('\uE001') && (a[xi + 1] || '').startsWith('\uE002') ? '\uE003' + x.slice(1) : x.replace(/^[\uE001\uE004]/, '')).join('<br>'); }); }); }
  }

  /* SD-119 细化（用户 2026-10-03 采纳三条）：
     ③ 父项（以「：」结尾）下只有一个子项 → 合并成一行写完；
     ② 一格里的圆点项都以粗体「小标题：」开头 → 不加圆点，小标题即标记，第二行起悬挂对齐（MK ）；
     ① 子项本身已有 ①② / 1. 编号 → 不再加「–」（渲染处判断） */
  parsed.forEach(r => r.cells.forEach(c => {
    if (!/[-]/.test(String(c.text))) return;
    const mkOf = (x) => (String(x).match(/^[-]+/) || [''])[0];
    const isChild = (x) => mkOf(x).startsWith('') || mkOf(x) === '';
    let segs = String(c.text).split(/<br\s*\/?>/);
    const out = [];
    for (let i = 0; i < segs.length; i++) {
      const x = segs[i];
      if (!isChild(x) && /[：:]\s*(<\/[^>]+>\s*)*$/.test(x) && i + 1 < segs.length && isChild(segs[i + 1]) && !(i + 2 < segs.length && isChild(segs[i + 2]))) {
        out.push(x.replace(/\s+$/, '') + segs[i + 1].slice(mkOf(segs[i + 1]).length).trim()); i++; continue; }
      out.push(x);
    }
    segs = out;
    const plainS = (x) => unesc(String(x).replace(/^[-]+/, '').replace(/<[^>]+>/g, '')).trim();
    /* 编号续项不加圆点（噜噜 M12-001～007，2026-10-03）：「• ② …」→ 编号子项；前一项里「……：① ……」拆成父项（加粗）+「① ……」 */
    { const out2 = [];
      for (let i = 0; i < segs.length; i++) {
        const x = segs[i];
        if (mkOf(x) === '' && /^[②-⑳]/.test(plainS(x))) {
          const pi = out2.length - 1, prev = pi >= 0 ? out2[pi] : '';
          if (prev && mkOf(prev) === '') { const k = prev.indexOf('①'), head = k > 0 ? prev.slice(0, k) : '';
            if (k > 0 && /[：:]\s*(<[^>]+>\s*)*$/.test(head) && head.split('<').length === head.split('>').length) {
              out2[pi] = head.trimEnd(); out2.push('' + prev.slice(k)); } }
          out2.push('' + x.slice(1)); continue; }
        out2.push(x); }
      segs = out2; }
    const tops = segs.filter(x => mkOf(x) === '');
    if (tops.length >= 2 && tops.every(x => /^\s*<(strong|b)>/.test(x) && /^[^：:，。；]{2,16}[：:]\s*\S/.test(plainS(x))))
      segs = segs.map(x => mkOf(x) === '' ? '' + x.slice(1) : x);
    c.text = segs.join('<br>');
  }));
  /* 2026-10-03 用户「要加圆点就整个一列都加圆点」：同一列里有「•」格时，粗体小标题段（）也改为「•」，整列一致；整列都是小标题段才保持不加点 */
  { const colsB = new Set(), colsL = new Set();
    parsed.forEach((r, ri) => { if (/hdr|note|premise|warn/.test(r.cls)) return;
      r.cells.forEach((c, k) => { const t = String(c.text); if (//.test(t)) colsB.add(startCol[ri][k]); if (//.test(t)) colsL.add(startCol[ri][k]); }); });
    parsed.forEach((r, ri) => { if (/hdr|note|premise|warn/.test(r.cls)) return;
      r.cells.forEach((c, k) => { const span = [...Array(c.colspan || 1).keys()].some(d => colsB.has(startCol[ri][k] + d));   // 跨列格：跨到的任一列有「•」也算（速查 125 Ⅱ 类说明格）
        if ((span || /(^|\s)cell-bullet(\s|$)/.test(c.cls || '') || c.modelRowStyle === 'bullet') && //.test(String(c.text))) c.text = String(c.text).replace(//g, ''); }); }); }   // SD-255：两型列一律加点，粗体小标题段也加「•」
  /* SD-120 单句不加点·总收口（2026-10-03 全书审查：「同列统一」等前面的步骤会给单句格补「•」）：
     一格里只有一个「•」项（可带悬挂续句、没有子项）→ 算单句。整列都是单句：去掉标记、整列居中；混合列：单句格改为不加点、文字对齐（）；跨列格单句直接去点 */
  if (process.env.DOC_SINGLE_NODOT) { const single = (c) => { const ls = String(c.text).split(/<br\s*\/?>/).filter(x => x.replace(/<[^>]+>|[-\s]/g, ''));
      return ls.length >= 1 && ls[0].startsWith('') && (ls[0].match(/^[-]+/) || [''])[0] === ''
        && ls.slice(1).every(x => /^/.test(x)) && (String(c.text).match(//g) || []).length === 1; };
    const hrS = parsed.find(r => r.cls.includes('hdr')), hriS = hrS ? parsed.indexOf(hrS) : -1;
    const byCol = new Map();
    parsed.forEach((r, ri) => { if (/hdr|note|premise|warn/.test(r.cls)) return;
      r.cells.forEach((c, k) => { if (c.head || startCol[ri][k] === 0) return;
        if (c.colspan !== 1) { if (single(c)) c.text = String(c.text).replace(/|/g, ''); return; }
        const col = startCol[ri][k]; if (!byCol.has(col)) byCol.set(col, []); byCol.get(col).push(c); }); });
    byCol.forEach((cs, col) => {
      const content = cs.filter(c => String(c.text).replace(/<[^>]+>|[-\s—－\-–\/／无空]/g, ''));
      const sg = content.filter(single); if (!sg.length) return;
      const allSingle = content.every(c => single(c) || !/[-]/.test(String(c.text)) && String(c.text).split(/<br\s*\/?>/).filter(x => x.replace(/<[^>]+>|\s/g, '')).length <= 1);
      if (allSingle) {
        content.forEach(c => { c.text = String(c.text).replace(/|/g, ''); });
        if (hrS) hrS.cells.forEach((hc, hk) => { if (startCol[hriS][hk] === col) hc.cls = (String(hc.cls || '').replace(/(^|\s)col-(bullet|plain|left)(?=\s|$)/g, ' ') + ' col-center').trim(); });
      } else { sg.forEach(c => { c.text = String(c.text).replace(//, ''); });
        /* 混合列里没有标记的句子格（≥ 8 字）也靠左、文字与圆点项对齐（噜噜 M12 Z7，第 573 页「改出（续）」） */
        content.forEach(c => { const t = String(c.text); if (/[-]/.test(t)) return;
          const segs1 = t.split(/<br\s*\/?>/).filter(x => x.replace(/<[^>]+>|\s/g, ''));
          if (segs1.length === 1 && unesc(t.replace(/<[^>]+>/g, '')).trim().length >= 8 && !/^\s*([①-⑳]|\d+[.、])/.test(unesc(t.replace(/<[^>]+>/g, '')))) c.text = '' + t.trim(); }); }
    }); }
  if (process.env.CELL_DUMP && !PROBE) {   // 复审用：把分条后的每格文字（含标记）写出，供 audit_cells.py 查同列 / 同格不统一
    const pl = (t) => unesc(String(t).replace(/\s+/g, ' ').replace(/ ?<br\s*\/?> ?/g, '\n').replace(/<[^>]+>/g, '')).replace(/\n([\uE001-\uE006]+) /g, '\n$1');
    const hr = parsed.find(r => r.cls.includes('hdr'));
    fs.appendFileSync(process.env.CELL_DUMP, JSON.stringify({ hdr: hr ? hr.cells.map(c => pl(c.text)) : [],
      rows: parsed.map((r, ri) => ({ cls: r.cls, cells: r.cells.map((c, k) => ({ col: startCol[ri][k], span: c.colspan, head: !!c.head, t: pl(c.text) })) })) }) + '\n');
  }
  const dataNeed = new Array(nCols).fill(0);   // 数据行
  const hdrNeed = new Array(nCols).fill(0);   // 表头行
  parsed.forEach((r, ri) => {
    const isH = r.cls.includes('hdr');
    if (r.cls.includes('note') || r.cls.includes('premise')) return;
    r.cells.forEach((c, k) => {
      const ci = startCol[ri][k];
      if (c.colspan === 1 && ci < nCols) {
        /* 分条 / 子项的缩进也占宽度（4.21 第 8 条：窄表里「– 子项」因缩进多折出一行只剩「80%；」） */
        const indVis = (sg) => { const mk = (sg.match(/^[\uE001-\uE006]+/) || [''])[0];
          return mk === '\uE002\uE002' ? 6.5 : mk === '\uE002' || mk === '\uE005' ? 4.4 : mk ? 2.4 : 0; };   // 缩进 560 / 360～380 / 200 DXA，按 9pt 汉字 180 DXA = 2 个宽度单位折算
        const longest = Math.max(...String(c.text).split(/<br\s*\/?>/).map(sg => vis(sg) + indVis(sg)));
        const t = isH || c.head ? hdrNeed : dataNeed;
        t[ci] = Math.max(t[ci], longest);
      }
    });
  });
  /* 内容多的表格撑满页宽以减少折行行数；内容少的按内容长度收缩 */
  let maxCell = 0, totalVis = 0;
  for (const r of parsed) {
    for (const c of r.cells) { const v = vis(c.text); if (v > maxCell) maxCell = v; totalVis += v; }
  }
  const heavy = maxCell >= 60 || totalVis >= 600;

  /* 每列「真实需要」的视觉宽度（不设上限）；表头权重 0.6，避免表头把数字列撑空 */
  const raw = dataNeed.map((d, i) => Math.max(d, hdrNeed[i] * 0.6, 3));

  /* 总宽：内容多的撑满页宽，内容少的按需收缩 */
  const CHAR = 132, PAD = 250, FLOOR = 520;   // PAD 随左留白 90→170 加 80
  const wantedAll = raw.reduce((a, n) => a + Math.round(n * CHAR) + PAD, 0);
  /* 短标签列按下面的 FLOOR 取宽，比它「想要」的宽；差额要补进总宽，否则长句列被挤窄、平白多折一行（4.21 第 8 条） */
  const floorExtra = raw.reduce((a, n) => a + (n <= 20 ? Math.max(0, 520 - (Math.round(n * CHAR) + PAD + 160)) : 0), 0);
  const TW = heavy ? TOTAL : Math.min(TOTAL, Math.max(wantedAll + floorExtra, Math.round(TOTAL * 0.42)));

  /* 「根据内容自动调整」：短标签列（故障 / 角色 / 序 / 步骤…）按内容定宽，
     余下的宽度全部让给内容最多的列（处置 / 动作 / 说明），以减少折行行数。 */
  const narrowSet = new Set();
  const NARROW = 20;                    // ≤10 个汉字视为短标签列（项目 / 场景 / 序号 / 数值列）
  const wideIdx = [], W = new Array(nCols).fill(0);
  let fixed = 0;
  for (let i = 0; i < nCols; i++) {
    if (raw[i] <= NARROW) {
      narrowSet.add(i);
      W[i] = Math.max(FLOOR, Math.round(raw[i] * CHAR) + PAD + 160);  // +160：覆盖单元格左右边距，短标签不折行
      fixed += W[i];
    } else wideIdx.push(i);
  }
  if (!wideIdx.length) {                // 全是短列：按内容比例铺开
    const sum0 = raw.reduce((a, b) => a + b, 0);
    for (let i = 0; i < nCols; i++) W[i] = Math.floor(TW * raw[i] / sum0);
  } else {
    let rest = TW - fixed;
    if (rest < wideIdx.length * 1600) { // 短列占太多：整体按比例回退
      const sum0 = raw.reduce((a, b) => a + b, 0);
      for (let i = 0; i < nCols; i++) W[i] = Math.floor(TW * raw[i] / sum0);
    } else {
      const sumW = wideIdx.reduce((a, i) => a + raw[i], 0);
      for (const i of wideIdx) W[i] = Math.floor(rest * raw[i] / sumW);
    }
  }
  /* 速查区：短列（最长一行 ≤ 15 个汉字的短标签、短语）给足宽度、一律不折行；
     剩余宽度分给长句列：先按各列最长一行（封顶约 28 字）给，放不下再按比例压，但每列不低于约 11 字 */
  if (COMPACT || FIT_ALL) {
    /* 紧凑模式按实际字宽估算（9pt：汉字约 180 DXA；大写拉丁字母略宽、小写 / 数字约半个汉字、
       空格与标点更窄），让列宽「刚好放下」而不是按粗估留大片空白 */
    const CHAR = 96;
    const vis = (t) => {
      const s = unesc(String(t).replace(/<[^>]+>/g, '').replace(HIDE_TBD ? /〔待补来源〕/g : /(?!)/g, '')).replace(/\*\*/g, '');
      let n = 0;
      for (const ch of s) n += /[\u2E80-\u9FFF\uFF00-\uFFEF\u2190-\u21FF\u2200-\u22FF\u00B1\u00D7]/.test(ch) ? 2
        : /[A-Z]/.test(ch) ? 1.35 : /[a-z0-9]/.test(ch) ? 1.05 : /\s/.test(ch) ? 0.6 : 1.1;
      return Math.ceil(n);
    };
    const SHORT = 36, CAP = 64, MINL = 22, EXTRA = PAD + 200;
    /* 跨行合并的格子纵向空间多，可折成几行而不增加表高：按「最长一行 ÷ 跨行数」计 */
    const need2 = new Array(nCols).fill(0), segL = [];
    parsed.forEach((r, ri) => {
      if (r.cls.includes('hdr') || r.cls.includes('note') || r.cls.includes('premise')) return;
      r.cells.forEach((c, ck) => {
        if (c.colspan !== 1) return;
        const ci2 = startCol[ri][ck];
        const sgs = String(c.text).split(/<br\s*\/?>/);
        const hasMain = sgs.some(sg => !/^\s*(<[^>]+>)*\s*[（(]/.test(sg) && vis(sg) > 0);
        sgs.forEach(sg => { let v = vis(sg); if (v <= 0) return;
          /* 名称下另起一行的括注（补充说明）允许折行：按不超过约 10 个汉字计宽 */
          if (hasMain && /^\s*(<[^>]+>)*\s*[（(]/.test(sg)) v = Math.min(v, 20);
          /* 「A / B」并列的较长格：允许在「 / 」处折行，按最长一段计宽（用户 2026-09-29：1.3 A-2 数值列过宽） */
          if (v > 30 && / \/ /.test(sg)) v = Math.min(v, Math.max(...sg.split(/ \/ /).map(x => vis(x))) + 2);
          (segL[ci2] = segL[ci2] || []).push(v); });
      });
    });
    /* 每列所需宽度：以多数行一行排下为准；个别特别长的行（超过该列第 75 百分位长度的 1.5 倍）允许折行，
       避免一两行长括注把整列撑宽、其余行两侧留白（用户 2026-09-29：第 36 条首列仍有空白） */
    for (let k = 0; k < nCols; k++) {
      const a = (segL[k] || []).slice().sort((x, y) => x - y);
      if (!a.length) continue;
      const mx = a[a.length - 1], p75 = a[Math.min(a.length - 1, Math.floor(a.length * 0.75))];
      need2[k] = mx;   // （曾试过按第 75 百分位封顶，会把个别长格挤成细长条，已取消；只对名称下的括注放宽）
    }
    /* 表头：短表头（如「737-NG」）不折行；长表头按 0.6 计，允许折行，避免把数字列撑空 */
    const hdrV = new Array(nCols).fill(0);
    parsed.forEach((r, ri) => { if (r.cls.includes('hdr')) r.cells.forEach((c, ck) => {
      if (c.colspan === 1) hdrV[startCol[ri][ck]] = Math.max(hdrV[startCol[ri][ck]], ...String(c.text).split(/<br\s*\/?>/).map(vis)); }); });
    /* 不可断开的词（【机型】标签、英文 / 数字串、时刻）计入列的最小宽度：表头与数据格都不许把它从中间拆开（2026-09-29 全书排版复查） */
    const tokMin = new Array(nCols).fill(0);
    parsed.forEach((r, ri) => { if (/note|premise|warn/.test(r.cls)) return;
      r.cells.forEach((c, ck) => { if (c.colspan !== 1) return; const ci5 = startCol[ri][ck];
        const plain = unesc(String(c.text).replace(/<br\s*\/?>/g, ' ').replace(/<[^>]+>/g, '')).replace(/〔待补来源〕/g, '');
        (plain.match(/\d{1,2}:\d{2}\s*[—–\-~～]\s*\d{1,2}:\d{2}|(?:【[^】]{1,12}】)?[A-Za-z0-9][A-Za-z0-9.\/\-:+%°]*|【[^】]{1,12}】/g) || []).forEach(tk => { tokMin[ci5] = Math.max(tokMin[ci5], Math.ceil((vis(tk) + 1) * (ci5 === 0 || r.cls.includes('hdr') ? 1.12 : 1.02))); }); }); });   // 首列与表头为粗体，略宽
    const full = need2.map((n, i2) => Math.max(n, hdrV[i2] <= 14 ? hdrV[i2] : hdrV[i2] * 0.6, tokMin[i2], 3));
    const isShort = full.map(n => n <= SHORT);
    /* 短列不折行，但不能挤占长句列：有长句列时，单个短列 ≤ 25% 页宽、短列合计 ≤ 50% 页宽，
       超出的从最宽的短列起改按长列参与分宽（允许在 <br> 之外折行） */
    const demoted = new Set();
    if (isShort.some(s => !s)) {
      const sw = i2 => Math.round(full[i2] * CHAR) + EXTRA;
      for (;;) {
        const sIdx = full.map((n, i2) => i2).filter(i2 => isShort[i2]);
        if (!sIdx.length) break;
        const tot = sIdx.reduce((a2, i2) => a2 + sw(i2), 0);
        const wid = sIdx.reduce((a2, i2) => (sw(i2) > sw(a2) ? i2 : a2), sIdx[0]);
        if (sw(wid) > TOTAL * 0.25 || tot > TOTAL * 0.5) { isShort[wid] = false; demoted.add(wid); } else break;
      }
    }
    const w = full.map((n, i2) => isShort[i2] ? Math.max(FLOOR, Math.round(n * CHAR) + EXTRA) : 0);
    const used = w.reduce((a2, b2) => a2 + b2, 0);
    const longIdx = full.map((n, i2) => i2).filter(i2 => !isShort[i2]);
    if (longIdx.length) {
      /* 每列内容总量（各数据格视觉宽度之和）：内容越多的长句列分到越宽，减少折行行数 */
      const amount = new Array(nCols).fill(0);
      parsed.forEach((r, ri) => {
        if (r.cls.includes('hdr') || r.cls.includes('note') || r.cls.includes('premise')) return;
        r.cells.forEach((c, ck) => { if (c.colspan === 1) amount[startCol[ri][ck]] += vis(String(c.text).replace(/<br\s*\/?>/g, '')); });
      });
      const oneLine = i2 => Math.round(full[i2] * CHAR) + EXTRA;            // 该列最长一格排成一行所需
      const room = TOTAL - used;
      const heavy = longIdx.some(i2 => full[i2] > CAP);                   // 有格子一行放不下：可以用满页宽
      const fits = longIdx.reduce((a2, i2) => a2 + Math.min(oneLine(i2), Math.round(CAP * CHAR) + EXTRA), 0);
      const target = heavy ? room : Math.min(room, fits);
      /* 贪心分宽：每次把一小段宽度给「能让整表总行数减少最多」的那一列（没有能减少的就给内容最多的列），
         直到用完目标宽度或各列都一行放得下——效果是：短语列尽量一行排完，长句列分到剩下的宽度 */
      const UNIT = CHAR;
      const rowsC = [];
      parsed.forEach((r, ri) => {
        if (r.cls.includes('hdr') || r.cls.includes('note') || r.cls.includes('premise')) return;
        rowsC.push(r.cells.map((c, ck) => ({ ci: startCol[ri][ck], span: c.colspan, rs: c.rowspan || 1,
          segs: String(c.text).split(/<br\s*\/?>/).map(sg => vis(sg.trim())) })));
      });
      /* 评分 = 行高总和 × 10 + 各格折行数之和：先压表格高度，高度不变时也尽量少折行 */
      const lines = (ww) => rowsC.reduce((h, row) => {
        const ls = row.map(c => {
          let wd = 0; for (let k = 0; k < c.span; k++) wd += ww[Math.min(c.ci + k, nCols - 1)];
          const per = Math.max(4, (wd - 180) / UNIT);
          return c.segs.reduce((a2, v) => a2 + Math.max(1, Math.ceil(v / per)), 0);
        });
        const hs = row.map((c, k) => ls[k] / c.rs);          // 合并格的行数摊到所跨各行
        return h + Math.max(1, ...hs) * 10 + ls.reduce((a2, x) => a2 + x, 0) * 2;
      }, 0);
      /* 被降级的短列（标签列）：括号前的主名称仍保证一行排下，只让括注部分折行 */
      const headVis = new Array(nCols).fill(0);
      parsed.forEach((r, ri) => {
        if (r.cls.includes('hdr') || r.cls.includes('note') || r.cls.includes('premise')) return;
        r.cells.forEach((c, ck) => { const ci3 = startCol[ri][ck]; if (c.colspan === 1 && demoted.has(ci3))
          String(c.text).split(/<br\s*\/?>/).forEach(sg => { headVis[ci3] = Math.max(headVis[ci3], vis(sg.trim().split(/[（(]/)[0])); }); });
      });
      /* 「轻列」：非首列、内容很少（不到最重长句列的 1/5）却因一两句短语被撑宽的列（如速查区第 47 条「目视警戒」列、
         跨行合并的一句话）——允许折成两行，把宽度让给说明列，减少说明列的折行（用户 2026-09-29） */
      const heaviest = Math.max(1, ...longIdx.map(i2 => amount[i2]));
      const light = new Set(heavy ? longIdx.filter(i2 => i2 > 0 && demoted.has(i2) && amount[i2] <= 0.2 * heaviest) : []);   // 只在有长句列（用满页宽）的表里做
      const twoLine = i2 => Math.round(Math.max(14, Math.ceil(full[i2] / 2) + 1, tokMin[i2]) * CHAR) + EXTRA;
      if (process.env.W_LOG && light.size) console.error('LIGHT', [...light].join(','), String(parsed[0].cells.map(c => c.text).join('/')).replace(/<[^>]+>/g, '').slice(0, 40));
      longIdx.forEach(i2 => { w[i2] = light.has(i2) ? Math.min(oneLine(i2), twoLine(i2)) : Math.min(oneLine(i2), Math.round(TOTAL * 0.23), Math.round(Math.max(8, demoted.has(i2) ? headVis[i2] : 0) * CHAR) + EXTRA); });    // 起点：约 4 个汉字，其余交给贪心分配
      /* 长列下限：约 10 个汉字（放得下一行时取一行宽），避免某列被挤成每行几个字的细长条；轻列下限为两行宽 */
      longIdx.forEach(i2 => { w[i2] = Math.max(w[i2], light.has(i2) ? Math.min(oneLine(i2), twoLine(i2)) : Math.min(oneLine(i2), 28 * CHAR + EXTRA)); });
      const start = longIdx.reduce((a2, i2) => a2 + w[i2], 0);
      if (start > target) longIdx.forEach(i2 => { w[i2] = Math.max(FLOOR, Math.floor(w[i2] * target / start)); });
      let left = target - longIdx.reduce((a2, i2) => a2 + w[i2], 0);
      const STEP = 150;
      while (left >= STEP) {
        const cand = longIdx.filter(i2 => w[i2] + STEP <= oneLine(i2) + STEP);
        if (!cand.length) break;
        const base = lines(w);
        let best = -1, gain = 0;
        for (const i2 of cand) { w[i2] += STEP; const g = base - lines(w); w[i2] -= STEP; if (g > gain) { gain = g; best = i2; } }
        if (best < 0) best = cand.reduce((a2, i2) => (amount[i2] / w[i2] > amount[a2] / w[a2] ? i2 : a2), cand[0]);
        w[best] += STEP; left -= STEP;
      }
    }
    /* 跨列合并格文字多、而所跨各列按短内容定宽时：把所跨列加宽到该格最长一行放得下（不超过页宽），
       减少合并格的折行行数、避免右侧大片空白（用户 2026-09-29：1.2 B-1「失速警告逻辑」） */
    {
      const spanCells = [];
      parsed.forEach((r, ri) => {
        if (r.cls.includes('hdr') || r.cls.includes('note') || r.cls.includes('premise')) return;
        r.cells.forEach((c, ck) => { if (c.colspan > 1) {
          const need = Math.max(...String(c.text).split(/<br\s*\/?>/).map(sg => vis(sg.trim())));
          spanCells.push({ ci: startCol[ri][ck], span: c.colspan, need }); } });
      });
      spanCells.sort((x, y) => y.need - x.need);
      for (const sc of spanCells) {
        const idx = []; for (let k = 0; k < sc.span; k++) idx.push(Math.min(sc.ci + k, nCols - 1));
        const cur = idx.reduce((a2, k) => a2 + w[k], 0);
        const others = w.reduce((a2, b2) => a2 + b2, 0) - cur;
        const want = Math.min(TOTAL - others, Math.round(sc.need * CHAR) + EXTRA);
        if (want > cur + 300) { const add = want - cur; idx.forEach(k => { w[k] += Math.floor(add * w[k] / cur); }); }
      }
    }
    const s = w.reduce((a2, b2) => a2 + b2, 0);
    for (let k2 = 0; k2 < nCols; k2++) W[k2] = s > TOTAL ? Math.floor(w[k2] * TOTAL / s) : w[k2];
  }
  /* 取整误差补给最后一个宽列（补给短列会让它无谓变宽） */
  const fixIdx = wideIdx.length ? wideIdx[wideIdx.length - 1] : nCols - 1;
  if (!(COMPACT || FIT_ALL)) W[fixIdx] += TW - W.reduce((a, b) => a + b, 0);
  if (PROBE) return { probeW: W.reduce((a2, b2) => a2 + b2, 0) };
  /* 同一条目里有多张表：统一到其中最宽者的宽度（多出的宽度按比例分给首列以外的各列） */
  {
    const tgt = TBL_TARGET[TBL_IDX] || 0, sumW = W.reduce((a2, b2) => a2 + b2, 0);
    /* 只做小幅对齐（本表已达目标宽度 85% 以上时）；差得多就保持按内容的宽度——表格不留空白优先（用户 2026-09-29） */
    if (tgt > sumW + 200 && sumW >= 0.85 * tgt) {
      const idxs = nCols > 1 ? [...Array(nCols).keys()].slice(1) : [0];
      const base = idxs.reduce((a2, k2) => a2 + W[k2], 0) || 1;
      idxs.forEach(k2 => { W[k2] += Math.floor((tgt - sumW) * W[k2] / base); });
    }
  }
  /* SD-72（2026-09-29 用户，速查区第 40 条）：表格没用满版面宽度时，不许让任何格子（尤其表头）无谓折行。
     把剩余宽度回填给正在折行的列：表头折行的列优先，其次按「补到一行放下所需宽度」由小到大，
     只补到刚好一行放下为止（不把短表硬撑满宽，仍守「按内容定宽、不留空白」）。 */
  if (COMPACT || FIT_ALL) {
    /* SD-204（2026-10-17 用户：「不是规则加了表格大小和宽度适应内容吗？为什么还会有表格大片空白的情况」）：定宽（w-NN）只作起始比例——
       以前定宽块放在实测收窄 / 加宽 / 拉满之后、把它们全部覆盖，定宽表永远不按内容收；现在先按比例给起始宽度，
       再走「不增行收窄」与 fit_fix 实测 W / NW / F / BW，表格按实际内容定宽。DOC_FIXW_LOCK=1 退回旧的锁死行为 */
    let FIX_ORIGIN = false;   // SD-204：定宽起始的表只吃 fit_fix 实测收窄 / 拉满，不走估算收窄（估算偏小会把实际折行的列收窄，拉满又不肯还给 SHRUNK 列，卡住）
    const W_LOCK = (parsed.find(r => r.cls.includes('hdr')) || { cells: [] }).cells.some(c => /(^|\s)w-lock(\s|$)/.test(c.cls || ''));   // SD-204：表头标 w-lock 的定宽表照旧锁死（实测会来回拉锯的少数表，按实测定好后锁住）
    if (!process.env.DOC_FIXW_LOCK && !W_LOCK) { const hrW0 = parsed.find(r => r.cls.includes('hdr'));
      if (hrW0) { const hri0 = parsed.indexOf(hrW0), pct0 = new Array(nCols).fill(0);
        hrW0.cells.forEach((hc, hk) => { const m = String(hc.cls || '').match(/(?:^|\s)w-(\d+)(?:-(\d+))?(?=\s|$)/); if (!m) return;
          const c0 = startCol[hri0][hk]; pct0[c0] = +m[1]; if (m[2] && hc.colspan >= 2) pct0[c0 + 1] = +m[2]; });
        const tot0p = pct0.reduce((a2, b2) => a2 + b2, 0);
        if (tot0p > 0 && pct0.every(v => v > 0)) { FIX_ORIGIN = true; for (let k = 0; k < nCols; k++) W[k] = Math.floor(TOTAL * pct0[k] / Math.max(tot0p, 100)); } } }
    const fineVis = (t) => { const s0 = unesc(String(t).replace(/<[^>]+>/g, '').replace(/〔待补来源〕/g, '')).replace(/\*\*/g, '').trim(); let n = 0;
      for (const ch of s0) n += /[⺀-鿿＀-￯\u2190-\u21FF\u2200-\u22FF\u00B1\u00D7]/.test(ch) ? 2 : /[A-Z]/.test(ch) ? 1.35 : /[a-z0-9]/.test(ch) ? 1.05 : /\s/.test(ch) ? 0.6 : 1.1; return n; };
    const U = 96;   // 9pt 下每视觉单位约 96 DXA（与列宽模型同一套字宽）
    const req = new Array(nCols).fill(0), hdrReq = new Array(nCols).fill(0);
    parsed.forEach((r, ri) => { if (/note|premise|warn/.test(r.cls)) return;
      r.cells.forEach((c, ck) => { if (c.colspan !== 1) return; const k = startCol[ri][ck];
        const bold = r.cls.includes('hdr') || c.head || k === 0;
        const need = Math.max(0, ...String(c.text).split(/<br\s*\/?>/).map(sg => Math.ceil(fineVis(sg) * U * (bold ? 1.08 : 1.03)) + 260));
        req[k] = Math.max(req[k], need); if (r.cls.includes('hdr')) hdrReq[k] = Math.max(hdrReq[k], need); }); });
    let slack = TOTAL - W.reduce((a2, b2) => a2 + b2, 0);
    const order = [...Array(nCols).keys()].filter(k => W[k] < req[k])
      .sort((x, y) => ((W[y] < hdrReq[y]) - (W[x] < hdrReq[x])) || ((req[x] - W[x]) - (req[y] - W[y])));
    let filled = 0;
    for (const k of order) { const gap = req[k] - W[k]; if (gap <= slack) { W[k] += gap; slack -= gap; filled++; } }
    if (process.env.W_LOG && filled) console.error('BACKFILL', filled, JSON.stringify(W), String(parsed[0].cells.map(c => c.text).join('/')).replace(/<[^>]+>/g, '').slice(0, 40));
    /* SD-84 末行孤字（2026-09-30 用户，速查区第 55 条「警」字单独占一行）：某格折行后末行只剩约 1～2 个字、且共 2～4 行时，
       从最宽的列匀出宽度（不超过其 12%），让该格少折一行 */
    /* 用空余页宽减少行数（用户 2026-10-03，第 29 页备用襟翼「限值」列）：表格没占满版面时，每一轮挑「加宽最少就能让该列最多行的格子少一行」的列加宽，
       直到空余用完或再也省不出行；只动数据格（含表头），跨列格不参与 */
    /* 不增行收窄（2026-10-05 用户，3.6 C-2「步骤」列：「表格有点太宽了，宽度应该刚好把内容放在里面就可以了」）：
       每列在各格（含表头）行数都不增加的前提下，收窄到刚好放下内容；收回的宽度交给下面的「用空余页宽减少行数」，
       用不上就让表格变窄。跨列格所在的列不动；通栏的前提 / 注 / 警告行行数也不许增加。 */
    /* 字宽口径（2026-10-05 按成品 PDF 实测 1900 行校准）：每视觉单位 9pt 常规 / 粗体中位 91 DXA、九成 ≤ 94；以拉丁字母为主的行九成 ≤ 99。
       取 94，拉丁字母占比越高加得越多（最多 100）；收窄时再加 3（约九成八分位），估小了会把一行挤成两行，宁可少收。原 96 × 1.03（粗体 × 1.08）对中文高估约 10%～16%，收窄时把一行挤成两行、加宽时以为放不下而不加 */
    const UNIT_W = (sg) => { const t = unesc(String(sg).replace(/<[^>]+>/g, '')).replace(/\s/g, ''); if (!t) return 94;
      const lat = [...t].filter(ch => ch.charCodeAt(0) < 128).length / [...t].length; return 94 + 6 * lat; };
    const SHRUNK = new Set();   // SD-151：不增行收窄过的列，后面拉满版心时不再分回宽度
    { const LN = (L, w) => Math.ceil(L / Math.max(1, w - 300));
      const spanned = new Set(); const cellsByCol = Array.from({ length: nCols }, () => []);
      parsed.forEach((r, ri) => { if (/note|premise|warn/.test(r.cls)) return;
        r.cells.forEach((c, ck) => { const k = startCol[ri][ck];
          if (c.colspan !== 1) { for (let q = 0; q < c.colspan; q++) spanned.add(k + q); return; }
          const segs = String(c.text).split(/<br\s*\/?>/).filter(sg => sg.replace(/<[^>]+>|[\uE001-\uE006\s]/g, '')).map(sg => {
            const mk0 = (sg.match(/^[\uE001-\uE006]+/) || [''])[0];
            return fineVis(sg.replace(/^[\uE001-\uE006]+/, '')) * (UNIT_W(sg) + 3) + (mk0 === '\uE006' ? 200 : 0) + SUB_IND(mk0); });
          if (segs.length) cellsByCol[k].push(segs); }); });
      const wide0 = parsed.filter(r => /note|premise|warn/.test(r.cls)).map(r => fineVis(String(r.cells.map(c => c.text).join('')).replace(/<br\s*\/?>/g, '')) * 90);
      const tot0 = W.reduce((a2, b2) => a2 + b2, 0), wl0 = wide0.map(L => LN(L, tot0));
      for (let k = 0; k < (FIX_ORIGIN ? 0 : nCols); k++) {
        if (spanned.has(k) || !cellsByCol[k].length) continue;
        const cur = cellsByCol[k].map(sg => sg.reduce((a2, L) => a2 + LN(L, W[k]), 0));
        const ORPH = 6 * 180;   // 末行至少留约 6 个字（SD-85；估算与实排有误差，留足余量）：只收窄到不会出现末行孤字的宽度
        const tailOK = (L, w) => { const av = Math.max(1, w - 300), n = Math.ceil(L / av); return n < 2 || L - (n - 1) * av >= ORPH; };
        const ok = w => cellsByCol[k].every((sg, q) => sg.reduce((a2, L) => a2 + LN(L, w), 0) <= cur[q] && sg.every(L => tailOK(L, w) || !tailOK(L, W[k])));
        const tokW = Math.max(0, ...cellsByCol[k].length ? parsed.flatMap((r, ri) => r.cells.filter((c, ck) => startCol[ri][ck] === k && c.colspan === 1)
          .flatMap(c => (unesc(String(c.text).replace(/<br\s*\/?>/g, ' ').replace(/<[^>]+>/g, '')).match(/(?:【[^】]{1,12}】)?[A-Za-z0-9][A-Za-z0-9.\/\-:+%°]*|【[^】]{1,12}】/g) || [])
          .map(tk => fineVis(tk) * 90 * 1.1 + 340))) : [0]);   // 英文 / 数字串、【机型】标签不能从中间拆开
        let lo = Math.max(FLOOR, Math.ceil(tokW)), hi = W[k];
        if (lo >= hi) continue;
        while (hi - lo > 30) { const mid = (lo + hi) >> 1; if (ok(mid)) hi = mid; else lo = mid; }
        const nw = Math.min(W[k], hi + 60);
        if (W[k] - nw >= 200) { if (process.env.W_LOG) console.error('SHRINK', k, W[k], '→', nw); W[k] = nw; SHRUNK.add(k); }
      }
      const tot1 = W.reduce((a2, b2) => a2 + b2, 0);
      const minTot = Math.max(0, ...wide0.map((L, q) => Math.ceil(L / wl0[q]) + 340 + 60));
      if (tot1 < minTot) { let j = 0; for (let q = 1; q < nCols; q++) if (W[q] > W[j]) j = q; W[j] += Math.min(minTot, tot0) - tot1; } }
    /* SD-143（2026-10-05 用户）：「在页面右侧空间足够的情况下，尽量增加文字多的表格宽度，以减少行数」。
       逐格算：每一轮在各列里找「加宽多少能让某一格少折一行」，按「每加 1 DXA 省几行」取最划算的一项加上，
       直到空余用完或再也省不出行（原来只在「该列行数最多的格全都能少一行」时才加宽，长格排不进一行时整列不动）。
       字宽口径与上面的「不增行收窄」一致（UNIT_W：94～100 DXA / 单位，左右留白 300）。跨列格不参与。 */
    if (process.env.DOC_FREEGROW_EST) { let free = TOTAL - W.reduce((a2, b2) => a2 + b2, 0);   // 2026-10-06：估算加宽默认关——实测通道（layout_measure grow / fill）已覆盖；估算把带括注的长标签当成多折一行，一次给太宽（5.5 鸟击「情形」列空 175pt）
      const LN2 = (L, w) => Math.ceil(L / Math.max(1, w - 300));
      const segsByCol = Array.from({ length: nCols }, () => []);
      parsed.forEach((r, ri) => { if (/note|premise|warn/.test(r.cls)) return;
        r.cells.forEach((c, ck) => { if (c.colspan !== 1) return; const k = startCol[ri][ck];
          String(c.text).split(/<br\s*\/?>/).forEach(sg => { if (!sg.replace(/<[^>]+>|[-\s]/g, '')) return;
            const mk0 = (sg.match(/^[-]+/) || [''])[0];
            segsByCol[k].push(fineVis(sg.replace(/^[-]+/, '')) * UNIT_W(sg) + (mk0 === '' ? 200 : 0)); }); }); });
      const colLines = (k, w) => segsByCol[k].reduce((a2, L) => a2 + LN2(L, w), 0);
      const _dbgSig = process.env.TBLDBG ? parsed.map(r => r.cells.map(c => String(c.text)).join('')).join('') : '';
      if (process.env.TBLDBG && _dbgSig.includes(process.env.TBLDBG)) {
        console.error('DBG-W', JSON.stringify(W), 'free', free, 'TOTAL', TOTAL);
        segsByCol.forEach((ss, k) => ss.forEach(L => { const n = LN2(L, W[k]); if (n >= 1) console.error('DBG-SEG', k, Math.round(L), 'n=', n); }));
      }
      for (let it = 0; it < 80 && free > 60; it++) {
        let best = -1, bestAdd = 0, bestRate = 0;
        for (let k = 0; k < nCols; k++) {
          if (!segsByCol[k].length) continue;
          const base = colLines(k, W[k]);
          const cands = new Set();
          for (const L of segsByCol[k]) { const n = LN2(L, W[k]); if (n >= 2) cands.add(Math.ceil(L / (n - 1)) + 300 + 40 - W[k]); }
          for (const add of cands) { if (add <= 0 || add > free) continue;
            const saved = base - colLines(k, W[k] + add), rate = saved / add;
            if (saved > 0 && rate > bestRate) { bestRate = rate; best = k; bestAdd = add; } }
        }
        if (best < 0) break;
        W[best] += bestAdd; free -= bestAdd;
        if (process.env.W_LOG) console.error('FREEGROW', best, bestAdd); } }
    const tail = new Array(nCols).fill(0);
    parsed.forEach((r, ri) => { if (/note|premise|warn/.test(r.cls)) return;
      r.cells.forEach((c, ck) => { if (c.colspan !== 1) return; const k = startCol[ri][ck];
        const bold = r.cls.includes('hdr') || c.head || k === 0, avail = W[k] - 340;   // 左留白 170 + 右 90 + 余量
        String(c.text).split(/<br\s*\/?>/).forEach(sg => {
          const mk0 = (sg.match(/^[\uE001-\uE006]+/) || [''])[0];
          const ind0 = (mk0 === '\uE006' ? 200 : 0) + SUB_IND(mk0);   // 悬挂圆点后   // 分条 / 子项的左缩进也占掉可用宽度
          const L = fineVis(sg.replace(/^[\uE001-\uE006]+/, '')) * 90 + ind0; if (avail <= 0 || !L) return;   // 按宋体 9pt 实际字宽（汉字 180 DXA，粗体同宽）
          const lines = Math.ceil(L / avail), rem = L - (lines - 1) * avail;
          if (lines >= 2 && lines <= 4 && rem <= 4.4 * 90) tail[k] = Math.max(tail[k], Math.ceil(L / (lines - 1)) + 340 + 60 - W[k]);
          /* 短标签 / 表头（约 20 字以内）折行：能一行放下就给够一行（SD-72 延伸：表内其他列有富余时也匀过来） */
          if (lines >= 2 && L <= 20 * 180 && !/[\uE001-\uE006]/.test(sg)) tail[k] = Math.max(tail[k], Math.ceil(L) + 340 + 60 - W[k]); }); }); });
    /* 表格没占满页宽时，用剩余页宽补末行孤字；只补窄表（不到页宽八成），避免整书重新分页 */
    { const used = W.reduce((a2, b2) => a2 + b2, 0); let free = used < TOTAL * 0.8 ? TOTAL - used : 0;
      for (let k = 0; k < nCols && free > 0; k++) if (tail[k] > 0) {
        const add = Math.min(tail[k], free); W[k] += add; free -= add; tail[k] -= add;
        if (process.env.W_LOG) console.error('TAILGROW', k, add); } }
    for (let k = 0; k < nCols; k++) if (tail[k] > 0) {
      let j = -1; for (let q = 0; q < nCols; q++) if (q !== k && (j < 0 || W[q] > W[j])) j = q;
      if (j >= 0 && tail[k] <= 0.12 * W[j] && W[j] - tail[k] > W[k] + tail[k]) { W[k] += tail[k]; W[j] -= tail[k];
        if (process.env.W_LOG) console.error('TAILFIX', k, tail[k]); }
    }
    /* SD-85 按 PDF 实测加宽（fit_fix.py 写入）：从最宽的另一列匀出，不超过其 15% */
    { const sig0 = secSig(parsed.map(r => r.cells.map(c => unesc(String(c.text).replace(/<[^>]+>/g, ''))).join('')).join('').replace(/[^\p{L}\p{N}]/gu, '').slice(0, 80));
      for (const [k, dd] of (WFIX.get(sig0) || [])) { if (k >= nCols) continue;
        let j = -1; for (let q = 0; q < nCols; q++) if (q !== k && (j < 0 || W[q] > W[j])) j = q;
        /* 2026-10-03 末行孤字：先用表格没占满的页宽，不够再从最宽的另一列匀出（上限由 15% 放宽到 25%） */
        const freeW = Math.max(0, TOTAL - W.reduce((a2, b2) => a2 + b2, 0)), f0 = Math.min(dd, freeW);
        if (f0 > 0) W[k] += f0;
        const d0 = j >= 0 ? Math.min(dd - f0, Math.floor(0.25 * W[j])) : 0;
        if (d0 > 0) { W[k] += d0; W[j] -= d0; } }
      /* SD-144 实测收窄（fit_fix 写入 NW:）：这一列按成品实测收到最长行 + 6pt，表格整体变窄；下限 FLOOR，防御性再留 tokMin */
      for (const [k, dd] of (NWFIX.get(sig0) || [])) { if (k >= nCols) continue;   // 2026-10-22：并排的表也按 SD-144 实测收窄（取消第 109 条「占满栏宽」）
        const lo = FLOOR;   // 2026-10-06：实测收窄已保证不增行，不再用估算的「不可断词宽」做下限（把「【737-NG】37000ft」当整体估宽过大，实测还能收也收不下去）
        const nv = Math.max(lo, W[k] - dd);
        if (process.env.W_LOG && nv < W[k]) console.error('NARROW', k, W[k], '→', nv);
        W[k] = nv; } }
    /* W12（SD-209，2026-10-19，货舱灭火「（DETECTOR FAULT）」被拆成 DETECTO / R）：任何列最终宽度不得小于本列最长英文 / 数字串的宽度——
       实测记录（NW: / W:）、起始比例、借宽都可能把列压到比一个英文词还窄，LibreOffice 会在字母中间断行。差额从最宽的另一列匀出。 */
    { const tokOf = (t) => (unesc(String(t).replace(/<br\s*\/?>/g, ' ').replace(/<[^>]+>/g, '')).match(/[A-Za-z0-9][A-Za-z0-9.\/\-:+%°]*/g) || []);
      for (let k = 0; k < nCols; k++) {
        const need = Math.max(0, ...parsed.flatMap((r, ri) => r.cells.filter((c, ck) => startCol[ri][ck] === k && c.colspan === 1).flatMap(c => tokOf(c.text).map(tk => fineVis(tk) * 90 * 1.1 + 340))));
        if (need <= W[k]) continue;
        let j = -1; for (let q = 0; q < nCols; q++) if (q !== k && (j < 0 || W[q] > W[j])) j = q;
        const d = need - W[k]; if (j < 0 || W[j] - d < FLOOR) continue;
        if (process.env.W_LOG) console.error('TOKMIN', k, W[k], '→', need);
        W[k] = need; W[j] -= d; } }
    /* SD-148（2026-10-06 用户选方案 A）：有折行长句格的表拉满版心宽——剩余页宽全给折行的文字列（按最长一段从长到短），
       每列只补到「最长一段排成一行」为止；补完仍有剩余说明已无折行，表格保持按内容的宽度。全是短格的表不动（仍守 SD-144 收窄）。
       放在实测加宽 / 收窄之后，最后一步决定总宽。 */
    /* SD-148 / 151 实测拉满（fit_fix 写入 F:）：右侧实测空余给实测折行最多的列；该列做过不增行收窄（SHRUNK）的，转给同表估算折行最多的其余列（第 31 页：宽度让给旁边挤的列） */
    { const sigX = secSig(parsed.map(r => r.cells.map(c => unesc(String(c.text).replace(/<[^>]+>/g, ''))).join('')).join('').replace(/[^\p{L}\p{N}]/gu, '').slice(0, 80));
      for (const [k0, dd] of (FFIX.get(sigX) || [])) { if (k0 >= nCols) continue;
        let k = k0;
        const nwF = new Set((NWFIX.get(sigX) || []).map(x => x[0]));   // 正在实测收窄的列不接收拉满宽度
        if (SHRUNK.has(k0) || nwF.has(k0)) {
          const est = (q) => { let n = 0; parsed.forEach((r, ri) => { if (/hdr|note|premise|warn/.test(r.cls)) return; r.cells.forEach((c, ck) => { if (startCol[ri][ck] !== q || c.colspan !== 1) return;
            String(c.text).split(/<br\s*\/?>/).forEach(sg => { const L = fineVis(sg.replace(/^[\uE001-\uE006]+/, '')) * UNIT_W(sg); if (L > 0) n += Math.ceil(L / Math.max(1, W[q] - 300)) - 1; }); }); }); return n; };
          let best = -1, bn = 0; for (let q = 0; q < nCols; q++) { if (q === k0 || SHRUNK.has(q) || nwF.has(q)) continue; const n = est(q); if (n > bn) { bn = n; best = q; } }
          if (best >= 0) k = best; else if (nwF.has(k0)) continue; }
        const add = Math.min(dd, Math.max(0, TOTAL - W.reduce((a2, b2) => a2 + b2, 0)));
        if (add > 0) { W[k] += add; if (process.env.W_LOG) console.error('FILL', k0, '→', k, add); } } }
    if (process.env.DOC_FILLWRAP_EST) {   // 2026-10-06：估算拉满默认关——估算会把宽度分给并不折行的列（第 12 页 C-4），改由 layout_measure 实测拉满（fill）
      const segsF = Array.from({ length: nCols }, () => []), spannedF = new Set();
      parsed.forEach((r, ri) => { if (/note|premise|warn/.test(r.cls)) return;
        r.cells.forEach((c, ck) => { const k = startCol[ri][ck];
          if (c.colspan !== 1) { for (let q = 0; q < c.colspan; q++) spannedF.add(k + q); return; }
          String(c.text).split(/<br\s*\/?>/).forEach(sg => { if (!sg.replace(/<[^>]+>|[\uE001-\uE006\s]/g, '')) return;
            const mk0 = (sg.match(/^[\uE001-\uE006]+/) || [''])[0];
            segsF[k].push(fineVis(sg.replace(/^[\uE001-\uE006]+/, '')) * UNIT_W(sg) + (mk0 ? 200 : 0) + SUB_IND(mk0)); }); }); });
      const longest = segsF.map(ss => Math.max(0, ...ss));
      const sigF = secSig(parsed.map(r => r.cells.map(c => unesc(String(c.text).replace(/<[^>]+>/g, ''))).join('')).join('').replace(/[^\p{L}\p{N}]/gu, '').slice(0, 80));
      const nwSet = new Set((NWFIX.get(sigF) || []).map(x => x[0]));   // 实测已确认不折行（fit_fix 写了 NW: 收窄）的列不拉宽，免得与收窄来回拉锯
      /* SD-151（2026-10-06 用户，第 31 页：「在不增加行数的情况下，尽量让这一列窄一点，同时给旁边的一列留点空间」）：
         收窄过（不增行）的列不再分回宽度；剩余页宽一小步一小步地给「当前折行最多」的列（最挤的先得），直到用完或都排成一行 */
      const LNF = (L, w) => Math.ceil(L / Math.max(1, w - 300));
      const linesF = (k) => segsF[k].reduce((a2, L) => a2 + LNF(L, W[k]), 0) - segsF[k].length;   // 该列因折行多出来的行数
      const cand = [...Array(nCols).keys()].filter(k => !spannedF.has(k) && !nwSet.has(k) && longest[k] > W[k] - 300);
      const pool = cand.some(k => !SHRUNK.has(k)) ? cand.filter(k => !SHRUNK.has(k)) : cand;
      let freeF = TOTAL - W.reduce((a2, b2) => a2 + b2, 0);
      for (let it = 0; it < 400 && freeF > 0; it++) {
        const open = pool.filter(k => longest[k] > W[k] - 300);
        if (!open.length) break;
        open.sort((x, y) => (linesF(y) - linesF(x)) || (W[x] - W[y]));
        const k = open[0], add = Math.min(freeF, 120, Math.ceil(longest[k]) + 300 + 60 - W[k]);
        if (add <= 0) break;
        W[k] += add; freeF -= add;
        if (process.env.W_LOG && it < 3) console.error('FILLWRAP', k, add); }
    }
  }
  /* w-NN（2026-10-06 用户，1.4 D-2 三种复飞方式按截图版式）：表头标 w-NN 的表按指定百分比分列宽（总宽＝版心），跨列表头按 w-NN-MM 写两小列；不参与实测加宽 / 收窄 */
  let fixedW = '';   // 2026-10-12：定宽类型写进 TBL_DUMP（full＝满宽定宽，W / NW / F 实测调整都不生效；narrow＝窄定宽，只有 W 加宽生效），fit_fix 据此不再空转
  { const hrW = parsed.find(r => r.cls.includes('hdr'));
    if (hrW && (process.env.DOC_FIXW_LOCK || hrW.cells.some(c => /(^|\s)w-lock(\s|$)/.test(c.cls || '')))) { const hriW = parsed.indexOf(hrW), pct = new Array(nCols).fill(0);   // SD-204：默认不再锁死（起始比例已在前面给过）
      hrW.cells.forEach((hc, hk) => { const m = String(hc.cls || '').match(/(?:^|\s)w-(\d+)(?:-(\d+))?(?=\s|$)/); if (!m) return;
        const c0 = startCol[hriW][hk]; pct[c0] = +m[1]; if (m[2] && hc.colspan >= 2) pct[c0 + 1] = +m[2]; });
      const tot = pct.reduce((a2, b2) => a2 + b2, 0);
      if (tot > 0 && pct.every(v => v > 0)) {
        fixedW = tot >= 100 ? 'full' : 'narrow';
        for (let k = 0; k < nCols; k++) W[k] = Math.floor(TOTAL * pct[k] / Math.max(tot, 100));   // 合计不足 100 时按版心宽的百分比（窄表不硬撑满）
        /* 2026-10-07 用户（完整版第 11 页 1.1 C-1「输送路径」折 3 行、表右侧大片空白却不加宽）：定宽表没占满版心时，
           fit_fix 的实测加宽（W:，SD-144 加宽省行 / 孤字）照样生效——只用右侧空余，不从别的列匀，各列定宽比例不变 */
        if (tot < 100) { const sigW = secSig(parsed.map(r => r.cells.map(c => unesc(String(c.text).replace(/<[^>]+>/g, ''))).join('')).join('').replace(/[^\p{L}\p{N}]/gu, '').slice(0, 80));
          for (const [k, dd] of (WFIX.get(sigW) || [])) { if (k >= nCols) continue;
            const f = Math.min(dd, Math.max(0, TOTAL - W.reduce((a2, b2) => a2 + b2, 0))); if (f > 0) W[k] += f; } } } } }
  /* 借宽（2026-10-15 用户，速查第 61 条 EEC 备用方式：「最右侧一列适当收窄也不会增加总行数，可以适当收窄最后一列同时适当加宽第二列」）：
     fit_fix 按实测写 BW:收列:借出列:DXA——借出列由 layout_measure 保证每格行数不增；定宽表（w-NN）也生效；col-eq 等宽列不收不借（两型列保持等宽） */
  let bwHdr = [], bwEq = [], bwLock = [];   // 2026-10-23：表头标 w-lock 的列不借入也不借出（G5「w-lock ↔ 借宽记录」；完整版 4.3「环节」锁 12% 被旧 BW 撑到 18%）
  { const hrB = parsed.find(r => r.cls.includes('hdr'));
    if (hrB) { const hriB = parsed.indexOf(hrB); bwHdr = new Array(nCols).fill('');
      hrB.cells.forEach((hc, hk) => { const c0 = startCol[hriB][hk]; if (c0 < nCols) bwHdr[c0] = unesc(String(hc.text).replace(/<[^>]+>/g, '')).trim();
        if (hc.colspan === 1 && /(^|\s)col-eq(\s|$)/.test(hc.cls || '')) bwEq.push(c0);
        if (hc.colspan === 1 && /(^|\s)w-lock(\s|$)/.test(hc.cls || '')) bwLock.push(c0); }); }
    const sigB = secSig(parsed.map(r => r.cells.map(c => unesc(String(c.text).replace(/<[^>]+>/g, ''))).join('')).join('').replace(/[^\p{L}\p{N}]/gu, '').slice(0, 80));
    for (const [k, j, dd] of (fixedW === 'full' ? [] : (BWFIX.get(sigB) || []))) {   // SD-207：满宽锁宽（w-lock）表不再套用借宽记录（落地交接矩阵锁宽后被旧 BW 记录改回）
      if (k >= nCols || j >= nCols || k === j || bwEq.includes(k) || bwEq.includes(j) || bwLock.includes(k) || bwLock.includes(j)) continue;
      const d = Math.min(dd, Math.max(0, W[j] - FLOOR));
      if (d > 0) { W[k] += d; W[j] -= d; if (process.env.W_LOG) console.error('BORROW', j, '→', k, d); } } }
  /* col-eq（2026-10-06 用户，1.3 B-1 发动机防冰「737-NG」「737-8」两列单独调成宽度一致）：表头标 col-eq 的几列，总宽不变、平分 */
  { const hrE = parsed.find(r => r.cls.includes('hdr'));
    if (hrE) { const hriE = parsed.indexOf(hrE), eq = [];
      hrE.cells.forEach((hc, hk) => { if (hc.colspan === 1 && /(^|\s)col-eq(\s|$)/.test(hc.cls || '')) eq.push(startCol[hriE][hk]); });
      if (eq.length >= 2) { const tot = eq.reduce((a2, k) => a2 + W[k], 0), each = Math.floor(tot / eq.length); eq.forEach(k => { W[k] = each; }); } } }
  if (process.env.W_LOG && (COMPACT || FIT_ALL)) console.error('W', nCols, JSON.stringify(W), String(parsed[0].cells.map(c => c.text).join('/')).slice(0, 40));

  /* 续表（表头 ghost）沿用上一段的列宽，竖线对齐，看起来是同一张表（用户 2026-10-03） */
  if (/^\s*<table[^>]*\btailtbl\b/.test(String(html)) && globalThis.__lastW) {   // 说明行单行表：总宽与列宽沿用上表
    const lw = globalThis.__lastW; if (lw.length === W.length) for (let k = 0; k < W.length; k++) W[k] = lw[k]; else { W.length = 0; W.push(lw.reduce((a2, b2) => a2 + b2, 0)); } }
  else if (!PROBE) { const isCont = parsed.some(r => /(^|\s)ghost(\s|$)/.test(r.cls || ''));
    if (process.env.DOC_CONT_SAMEW && isCont && globalThis.__lastW && globalThis.__lastW.length === W.length) for (let k = 0; k < W.length; k++) W[k] = globalThis.__lastW[k];   // 默认关：两段内容分布不同时硬套列宽反而折行更多（第 13 页三种复飞）
    globalThis.__lastW = W.slice(); }
  /* ---- 自动缩排：估算表格高度，超过一页时逐级缩小字号，尽量整表放在同一页 ---- */
  const PAGE_H = PAGE_HT - M_TOP - M_BOT;   // 可用高度（DXA），随页边距自适应
  const BUDGET = PAGE_H - 900;          // 留出小节标题与段间距
  const estimate = (sz) => {
    const unit = 132 * sz / 20;         // 每「视觉单位」宽度
    let h = 0;
    parsed.forEach((r, ri) => {
      let maxH = Math.round(17.5 * sz);
      r.cells.forEach((c, ck) => {
        const ci = startCol[ri][ck];
        let w = 0;
        for (let k = 0; k < c.colspan; k++) w += W[Math.min(ci + k, nCols - 1)];
        let lines = 0, np = 0;
        for (const seg0 of String(c.text).split(/<br\s*\/?>/)) {
          /* SD-78：加点 / 子项有悬挂缩进，可用行宽变窄；每多一段多一份段前后间距 */
          const mk = (seg0.match(/^[\uE001-\uE006]+/) || [''])[0];
          const ind = (mk === '\uE006' ? 200 : 0) + SUB_IND(mk);   // 悬挂圆点后：「•」与单句不占缩进；SD-180 分项缩进
          const perLine = Math.max(4, (w - 180 - ind) / unit);
          lines += Math.max(1, Math.ceil(vis(seg0.slice(mk.length).trim()) / perLine)); np++;
        }
        const ch = lines * Math.round(17.5 * sz) + Math.max(0, np - 1) * 40;
        if (ch > maxH) maxH = ch;
      });
      h += maxH + 120 + 40;   // 行高 + 单元格上下边距 + 段前后
    });
    return h;
  };
  let FS = 18, LN = 270, CM = 60;
  /* SD-80（2026-09-30 用户批准）：略超一页的表按级压缩后整表同页，级别由 fit_fix.py 按 PDF 实测逐级试出：
     1 级＝9pt 不变、收紧行距与单元格边距；2 级＝8.5pt；3 级＝8pt（底线，不再往下缩）。3 级仍放不下的照常分页。 */
  const tblText = parsed.map(r => r.cells.map(c => unesc(String(c.text).replace(/<[^>]+>/g, ''))).join('')).join('').replace(/[^\p{L}\p{N}]/gu, '');
  /* 2026-11-10（1109R13）：全书逐字相同的表（第一章「两型差异」表与 6.1 原表等，K-S23 要求逐字一致）签名相同，
     keep_force 的移页 / 压缩 / 列宽记录会被两张表共用（1.15.23 被 6.1.12 的 B: 记录误移页、6.1.1 被 1.2.29 的 Z~5 压过头）——
     这类表签名后加「@节号」区分；不重复的表签名不变 */
  const tblSig = secSig(tblText.slice(0, 80));
  const splitRow = /^\s*<table[^>]*\bsplit-ok\b/.test(String(html));   // split-ok：不压字号、允许行间分页，防孤行照常（与块索引表的 SPLITOK 分开）   // 源文件 <table class="ftn split-ok">：长清单行间正常分页、不压字号（用户 2026-10-03 大表方案，2.3 B-1）
  const onePageT = /^\s*<table[^>]*\bone-page\b/.test(String(html));   // SD-218：只有点名整页的表压缩字号，其余一律正文字号
  let shrinkLv = SPLITOK.has(tblSig) ? 0 : splitRow ? Math.min(2, SHRINK.get(tblSig) || 0) : !onePageT ? Math.min(6, SHRINK.get(tblSig) || 0) : (SHRINK.get(tblSig) || 0);   // 2026-10-21：一页放得下的表下截只差一点时，fit_fix 收紧 1～2 级留在本页（不拆）   // split-ok 最多 2 级（8.5pt），避免孤页；不压到 8pt
  const smallTbl = /^\s*<table[^>]*\bsmall\b/.test(String(html));   // 源文件标 small：整表缩小一档（2026-10-06 用户，2.7 落地程序职责交接矩阵「可以适当缩小，包括字体」）
  if (smallTbl && shrinkLv < 2) shrinkLv = 2;
  // one-page（用户点名整页的大表）不再一律压到 5 级：由 fit_fix 按实测超出量直接定级（超 ≤20% 给 3 级、≤35% 给 4 级、更多给 5 级），放得下就不压——字号尽量大（2026-10-06 用户：1.2 B-1 等拆开的大表按三种复飞方式的逻辑合成一张、整页）
  { const fl = String(html).slice(0, 120).match(/^\s*<table[^>]*\bfit-([1-6])\b/); if (fl) shrinkLv = Math.max(shrinkLv, +fl[1]); }   // 源文件 fit-N：直接用第 N 级（断表检测认不出的特殊结构大表，如 1.4 D-2 三种复飞方式内嵌单发子表，2026-10-06）
  if (shrinkLv) { FS = [18, 18, 17, 16, 16, 15, 14][shrinkLv]; LN = shrinkLv >= 6 ? 175 : shrinkLv >= 5 ? 185 : shrinkLv >= 4 ? 205 : shrinkLv === 3 ? 240 : 250; CM = shrinkLv >= 5 ? 10 : shrinkLv >= 4 ? 20 : 30; }   // 2026-10-23（用户：速查第 503 / 241 / 342 条「下面还有空间，过度缩小」）：4 级由 7.5pt 行距 210 改为 8pt 行距 205——8pt 到 7.5pt 之间加一档，字号不降、只收行距   // 5 级＝7pt：one-page 表 4 级仍放不下时（1.4 D-2）   // 4 级＝7.5pt：只给源文件标 one-page 的超大表（2026-10-06 用户，1.4 D-2 三种复飞方式：「不要拆分到不同的页……把所有字体和行间距都调到合适的大小」）
  else if (process.env.ALLOW_SHRINK && estimate(FS) > BUDGET) {   // 旧开关，仅手动调试用
    const fit = [17, 16].find(c => estimate(c) <= BUDGET);
    if (fit) { FS = fit; LN = 250; CM = 40; }
  }
  /* 表格整体能放进一页时，让 Word 尽量不要在中间断开 */
  /* ---- 逐列判定是否居中：数字列、项目 / 参数名称等短文本列一律水平居中 ---- */
  const NUMRE = /^[\s\d.,:;%~～×+\-—–/()（）°'"≤≥＜＞<>=A-Za-z①-⑳ⅠⅡⅢⅣⅤ一二三四五六七八九十]+$/;
  const centerCols = new Set();
  for (let ci = 0; ci < nCols; ci++) {
    let maxV = 0, n = 0, num = 0;
    parsed.forEach((r, ri) => {
      if (r.cls.includes('note') || r.cls.includes('premise') || r.cls.includes('hdr')) return;
      r.cells.forEach((c, ck) => {
        if (startCol[ri][ck] !== ci || c.colspan !== 1) return;
        const plain = unesc(String(c.text).replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
        n++; const v = vis(plain); if (v > maxV) maxV = v;
        if (NUMRE.test(plain) || plain === '' || plain === '—' || plain === '/') num++;
      });
    });
    if (!n) continue;
    if (maxV <= 24 || num / n >= 0.7) centerCols.add(ci);   // ≤12 汉字的短列，或以数字为主的列
  }

  /* 表格绝不跨页：能放进一页的一律整表保持（放不下时才允许自然分页） */
  /* 速查区：一列里过半的格是长句（很长或含多个分句）才整列左对齐；其余列（文字、数字、短句）居中 */
  /* 对齐（按内容判定）：一列里只要有格子要折行（首列标签除外：多个短标签分行仍居中），
     或有多段且含长句的格子，整列左对齐；其余（序号、数值、短标签、短语）居中 */
  const longCols = new Set(), semanticCenterCols = new Set();
  const colN = [], colL = [], colV = [], colT = [], paraCells = [];
  if (COMPACT || FIT_ALL) {
    const unitW = 96 * FS / 18;   // 与列宽模型同一套字宽（紧凑模式 9pt 汉字 ≈ 2 × 96 DXA）
    const vis = (t) => {
      const s0 = unesc(String(t).replace(/<[^>]+>/g, '').replace(HIDE_TBD ? /〔待补来源〕/g : /(?!)/g, '')).replace(/\*\*/g, '');
      let n = 0;
      for (const ch of s0) n += /[\u2E80-\u9FFF\uFF00-\uFFEF\u2190-\u21FF\u2200-\u22FF\u00B1\u00D7]/.test(ch) ? 2
        : /[A-Z]/.test(ch) ? 1.35 : /[a-z0-9]/.test(ch) ? 1.05 : /\s/.test(ch) ? 0.6 : 1.1;
      return n;
    };
    parsed.forEach((r, ri) => {
      if (r.cls.includes('note') || r.cls.includes('premise') || r.cls.includes('hdr') || r.cls.includes('warn')) return;
      r.cells.forEach((c, ck) => {
        if (c.colspan !== 1 || c.head) return;
        const ci2 = startCol[ri][ck];
        const per = Math.max(4, (W[ci2] - 180) / unitW);
        const segs = String(c.text).split(/<br\s*\/?>/).map(sg => vis(sg.trim())).filter(v => v > 0);
        /* ===== 表格对齐固定规则（2026-09-29 用户：按内容判断，写成固定规则，全书统一） =====
           R1 表头一律居中。R2 首列标签列整列居中加粗。
           R3 「段落型」格子左对齐：分条列举（≥ 3 行 ①② / 1. 2.），或估算排版后 ≥ 4 行，
              或去标记后总长 > 100（约 50 个汉字），或含句读（，。；）且总长 > 40（约 20 个汉字）。
              其余（数值、短语、一两行的短句）居中。
           R4 一列里段落型格子过半 → 整列左对齐（长文字列统一左齐）；否则整列居中，个别段落型格子单独左对齐。
           R5 「—」占位一律居中；所有格子纵向居中。 */
        const rawSegs = String(c.text).split(/<br\s*\/?>/).map(sg => unesc(sg.replace(/<[^>]+>/g, '')).replace(/〔待补来源〕/g, '').trim()).filter(Boolean);
        const enumN = rawSegs.filter(sg => /^([①-⑳]|\d+[.、)）]|[a-z][)）]|[A-Z]-\d+\s|第 ?\d+ ?[条步])/.test(sg)).length;
        const listy = rawSegs.length >= 3 && (enumN >= 2 || rawSegs.filter(sg => /[；;]$/.test(sg)).length >= 2);
        const hierarchyHint = rawSegs.length >= 3 && rawSegs.some((sg, si) =>
          si < rawSegs.length - 1 && /[：:]$/.test(sg) && !/[，。；]/.test(sg.replace(/[：:]$/, '')));
        const lines = segs.reduce((a2, v) => a2 + Math.max(1, Math.ceil(v / (per * 1.04))), 0);
        const total = segs.reduce((a2, v) => a2 + v, 0);
        const puncts = (rawSegs.join('').match(/[，。；]/g) || []).length;
        /* 2026-09-29 终检：防同列「锯齿」——多行且带句读的也算段落型；段落型占三分之一以上整列左齐 */
        /* 段落型：分条列举（≥ 3 行）、排版后 ≥ 4 行、或总长超过约 70 个汉字；三行以内的短句（如 1.4 C-1 俯仰 / 横滚方式）居中 */
        /* 2026-09-29 印刷版：带句读、约 20 字以上的整句，或约 50 字以上的长格，也算段落型（左齐）；
           长句居中在印刷品里显得散乱（2.2 C-2 例）。短语、数值、一两行短句仍居中（1.4 C-1 例） */
        const para = hierarchyHint || listy || lines >= 4 || total > 100 || (puncts >= 1 && total > 40);
        colN[ci2] = (colN[ci2] || 0) + 1;
        if (total > 30) colT[ci2] = (colT[ci2] || 0) + 1;   // 句子型格（约 15 字以上）
        if (para) { colL[ci2] = (colL[ci2] || 0) + 1; paraCells.push([ci2, c, hierarchyHint || listy || lines >= 4 || total > 100]); }
      });
    });
    /* 有段落型格子，且（段落型占三分之一以上，或多数格子是句子）→ 整列左齐，防同列锯齿 */
    for (let k3 = 0; k3 < nCols; k3++) if (colL[k3] && ((colL[k3] || 0) * 3 >= (colN[k3] || 1) || (colT[k3] || 0) * 2 > (colN[k3] || 1))) longCols.add(k3);
    /* 只要一列出现真正的段落 / 列举格，就把整列左齐；不再只改那个格子，
       避免同列短格居中、长格左齐形成锯齿。显式 col-center 可覆盖这一自动判定。 */
    paraCells.forEach(([k3, c, strong]) => { if (strong) longCols.add(k3); });
    /* 块索引 / 章索引的「条目」列一律左对齐（全书统一，不随条目多少变化） */
    { const hr = parsed.find(r => r.cls.includes('hdr'));
      if (hr) hr.cells.forEach((c, k4) => { if (/^(条目|本节条目|条目与主题)$/.test(unesc(String(c.text).replace(/<[^>]+>/g, '')).trim())) longCols.add(k4); }); }
    /* SD-75：原理 / 含义 / 方式等栏目若每格都是单一紧凑短句，即使自然折成 2～3 行也整列居中。
       这类文字承担「并列定义 / 机制」而非连续叙述；限制、说明、处置等长文列仍左对齐。 */
    { const hr = parsed.find(r => r.cls.includes('hdr'));
      const hri = hr ? parsed.indexOf(hr) : -1;
      const semanticHdr = /^(原理|工作原理|作用|方法|方式|状态|现象|结果|目的|含义|逻辑|动作与原理|触发条件|发生条件|进入条件|启动条件|激活条件|工作条件)$/;
      if (hr) hr.cells.forEach((hc, hk) => {
        if (hc.colspan !== 1) return;
        const ci4 = startCol[hri][hk];
        const ht = unesc(String(hc.text).replace(/<[^>]+>/g, '')).trim();
        if (!semanticHdr.test(ht)) return;
        let n4 = 0, ok4 = true;
        parsed.forEach((r, ri) => {
          if (/hdr|note|premise|warn/.test(r.cls)) return;
          r.cells.forEach((c, ck) => {
            if (startCol[ri][ck] !== ci4 || c.colspan !== 1 || c.head) return;
            const ss = String(c.text).split(/<br\s*\/?>/).map(x => unesc(x.replace(/<[^>]+>/g, '')).trim()).filter(Boolean);
            if (!ss.length) return;
            n4++;
            const joined = ss.join('');
            const enumN = ss.filter(x => /^([①-⑳]|\d+[.、)）]|[a-zA-Z][)）]|第 ?\d+ ?[条步])/.test(x)).length;
            const conditionColumn = /条件$/.test(ht);
            if (ss.length > (conditionColumn ? 3 : 2) || enumN >= 2 || (joined.match(/[，。；]/g) || []).length > 2 || vis(joined) > (conditionColumn ? 140 : 105)) ok4 = false;
          });
        });
        if (n4 && ok4) semanticCenterCols.add(ci4);
      });
    }
  }
  if (process.env.A_LOG && !PROBE) {
    const cols = [];
    for (let k = 0; k < nCols; k++) {
      let mx = 0, n = 0, multi = 0;
      parsed.forEach((r, ri) => { if (/hdr|note|premise|warn/.test(r.cls)) return;
        r.cells.forEach((c, ck) => { if (startCol[ri][ck] !== k || c.colspan !== 1 || c.head) return; n++;
          const segs = String(c.text).split(/<br\s*\/?>/);
          if (segs.length > 1) multi++;
          segs.forEach(sg => { let v = 0; for (const ch of unesc(sg.replace(/<[^>]+>/g, ''))) v += /[\u2E80-\u9FFF\uFF00-\uFFEF\u2190-\u21FF\u2200-\u22FF\u00B1\u00D7]/.test(ch) ? 2 : /[A-Z]/.test(ch) ? 1.35 : /[a-z0-9]/.test(ch) ? 1.05 : /\s/.test(ch) ? 0.6 : 1.1; mx = Math.max(mx, v); }); }); });
      cols.push({ w: W[k], need: Math.round(mx * 96 * FS / 18 + 260), n, multi, left: longCols.has(k) });
    }
    console.error('ALOG ' + JSON.stringify({ t: TBL_IDX, h: (hdrRowA => hdrRowA ? hdrRowA.cells.map(c => unesc(String(c.text).replace(/<[^>]+>/g, ''))).join('|') : '')(parsed.find(r => r.cls.includes('hdr'))), cols }));
  }
  /* 速查区：有合并单元格的表、或不到半页的表整表同页；其余大表允许分页（表头重复），避免整页留白 */
  const hasRowspan = parsed.some(r => r.cells.some(c => c.rowspan > 1));
  /* 一页放得下的表一律整表同页（宁可上一页留白，也不要拆开后多出一行重复表头） */
  /* SD-71（2026-09-29 用户）：一页放得下的表一律整表同页——宁可上一页留白，也不要页底只剩表头和一两行。
     （此前「超过半页即允许分页」的规则作废。）超过一页的大表才在行间分页，见下方 orphan 规则。 */
  /* 估算值贴近一页上限（> 95%）的表不整表绑定：估算有几个百分点误差（标题占位、换字体后行高变化），
     绑定后放不下时排版软件会在末行前硬断、留下孤行（2026-09-30 Songti SC 实测：3.8 分类表估 9325 / 预算 9566，实际放不下） */
  /* SD-79 两遍排版：第一遍按估算（留 12% 余量）；成品 PDF 里「断开但两截加起来放得进一页」的表，由 fit_fix.py 记下签名，
     第二遍强制整表同页（KEEP_FORCE 文件，一行一个签名）。签名＝表内文字只留字母数字后的前 80 字。 */
  if (!PROBE && process.env.TBL_DUMP) TBL_DUMPS.push({ sig: tblSig, ndata: parsed.filter(r => !/hdr|premise|note|warn|ghost/.test(r.cls)).length, rows: (() => { let cov = 0; return parsed.filter(r => !/hdr|premise|note|warn/.test(r.cls)).map(r => { const c = cov > 0; if (c) cov--; else if (r.cells[0] && (r.cells[0].rowspan || 1) > 1) cov = r.cells[0].rowspan - 1;
    return { t: r.cells.map(c2 => unesc(String(c2.text).replace(/<[^>]+>/g, ''))).join('').replace(/[^\p{L}\p{N}]/gu, '').slice(0, 24), c }; }); })(), fixed: fixedW || ((parsed.find(r => r.cls.includes('hdr')) || { cells: [] }).cells.some(c => /(^|\s)w-\d+/.test(c.cls || '')) ? 'origin' : ''),   /* SD-204：定宽起始表标 origin——fit_fix 照常收窄 / 拉满，但收窄只按「本格行数不增」 */ hdr: bwHdr, eq: bwEq, onepage: /\bone-page\b/.test(String(html).slice(0, 80)), text: tblText, ratio: +(estimate(FS) / BUDGET).toFixed(3), W: W.slice(),
    br: parsed.map(r => r.cells.map(c => unesc(String(c.text).replace(/<br\s*\/?>/g, '\u0001').replace(/<[^>]+>/g, '')).replace(/[^\p{L}\p{N}\u0001]/gu, '').replace(/\u0001/g, '|')).join('')).join('') });
  const onePage = /^\s*<table[^>]*\bone-page\b/.test(String(html));
  const keepTogether = onePage ? true : splitRow ? estimate(FS) <= BUDGET * 0.95 : ((estimate(FS) <= BUDGET * 0.88 || KEEP_FORCE.has(tblSig)) && !SPLITOK.has(tblSig));   // split-ok：正常字号放得下一页就整表同页，放不下才行间分页   // SD-78 实测：Songti SC 下个别表实际比估算高约 12%（4.20 A/P 可用性表 估 8575 / 实 ≈ 9640），留 15% 余量
  if (process.env.FIT_LOG) console.error('TBL rows=%d est=%d fs=%d keep=%s', parsed.length, estimate(FS), FS, keepTogether);

  /* 顶部连续的通栏前提行 + 表头行一起作「重复标题行」（Word 要求标题行从第一行起连续） */
  let lead = 0;
  while (lead < parsed.length && (parsed[lead].cls.includes('hdr') || parsed[lead].cls.includes('premise'))) lead++;
  if (!parsed.slice(0, lead).some(r => r.cls.includes('hdr'))) lead = 0;
  /* 防孤行（SD-71 修订）：大表首尾各保留若干行同页，但要按数据行数缩放，保证中间至少留一处可断开的位置；
     每一截至少 2 行（行少而高的块索引表，原「首 3 尾 3」等于全表绑定，放不下时只能在末行前硬断） */
  const dataN = parsed.length - lead;
  const orphHead = lead + (SPLITOK.has(tblSig) ? 0 : dataN >= 8 ? 2 : 1);   // 首截：表头 + 至少 2 行数据（大表 3 行）；允许按块分页的块索引表只要表头 + 1 块
  const orphTail = SPLITOK.has(tblSig) ? 2 : dataN >= 5 ? 3 : 2;           // 尾截：至少 3 行（数据行少时 2 行）；块索引续页至少 2 块（SD-71 不留孤行）
  /* 并列对比表（如「系统 A 供压组件 | 系统 B 供压组件」）：首列不是标签列，不加粗 */
  const hdrRow = parsed.find(r => r.cls.includes('hdr'));
  /* 表头可用 class="col-left" / class="col-center" 显式声明整列语义。
     这是列级规则，不是逐格特例：适用于「定义」等应整列居中的内容，
     以及「说明 / 条件 / 结果」等应整列左齐的内容。表头本身仍一律居中。 */
  /* 长段落不居中（用户 2026-10-03 全书评估第 1 条）：居中只给一行放得下的短内容；某列有段落超过约 1.3 行宽（语义换行也排不成整齐两行）时，
     整列数据格靠左（同列不锯齿），单句不加点照旧。表头、首列、占位格不受影响 */
  const longParaCols = new Set();
  const hdrCenterCols = new Set();
  { const hr0 = parsed.find(r => r.cls.includes('hdr'));
    if (hr0) { const hi = parsed.indexOf(hr0); hr0.cells.forEach((hc, hk) => { if (hc.colspan === 1 && /(^|\s)col-center(\s|$)/.test(hc.cls || '')) hdrCenterCols.add(startCol[hi][hk]); }); } }
  { const fwp = (t) => { let n = 0; for (const ch of unesc(String(t).replace(/^[\uE001-\uE006]+/, '').replace(/<[^>]+>/g, '')).trim()) n += /[\u2E80-\u9FFF\uFF00-\uFFEF\u2190-\u21FF\u2200-\u22FF\u00B1\u00D7]/.test(ch) ? 2 : /[A-Z]/.test(ch) ? 1.35 : /[a-z0-9]/.test(ch) ? 1.05 : /\s/.test(ch) ? 0.6 : 1.1; return n * 96 * FS / 18 + 260; };
    parsed.forEach((r, ri) => { if (/hdr|note|premise|warn/.test(r.cls)) return;
      r.cells.forEach((c, k) => { const ci = startCol[ri][k]; if (c.head || ci === 0) return;
        let w = 0; for (let j = 0; j < c.colspan; j++) w += W[Math.min(ci + j, nCols - 1)];
        /* 2026-10-03 用户（第 44、49、52 页）：只有真正的长段落才靠左——一段约 36 字以上且超过 1.3 行宽；
           短内容因为列窄折行仍居中。表头显式 col-center 的列，除非一段约 60 字以上，一律居中 */
        const nch = (p) => unesc(String(p).replace(/^[\uE001-\uE006]+/, '').replace(/<[^>]+>/g, '')).replace(/\s+/g, '').length;
        const hdrC = hdrCenterCols.has(ci);
        const long = !hdrC && String(c.text).split(/<br\s*\/?>/).some(p => fwp(p) > 1.3 * w && nch(p) >= 36);   // 显式 col-center 一律居中（用户 2026-10-03 第 49 页「触发音响」）
        if (!long) return;
        if (process.env.LONG_LOG && !PROBE) console.error('LONGCOL\t' + TBL_IDX + '\t' + ci + '\t' + unesc(String(c.text).replace(/<[^>]+>/g, '')).slice(0, 30));
        if (c.colspan === 1) longParaCols.add(ci); else c.longPara = true; }); }); }
  const forcedLeftCols = new Set(), forcedCenterCols = new Set();
  if (hdrRow) {
    const hri = parsed.indexOf(hdrRow);
    hdrRow.cells.forEach((hc, hk) => {
      if (hc.colspan !== 1) return;
      const ci4 = startCol[hri][hk];
      if (/(^|\s)col-left(\s|$)/.test(hc.cls || '')) forcedLeftCols.add(ci4);
      if (/(^|\s)col-center(\s|$)/.test(hc.cls || '')) forcedCenterCols.add(ci4);
    });
  }
  /* 块索引表（表头「块 / 主题 / 条目」）的「条目」列一律靠左（2026-10-05 用户：「所有块索引的条目，这一列内容统一靠左，不要居中」） */
  const blkLeft = new Set();
  if (hdrRow && hdrRow.cells.map(hc => unesc(String(hc.text).replace(/<[^>]+>/g, '')).replace(/\s+/g, '')).join('|') === '块|主题|条目') { blkLeft.add(2); forcedLeftCols.add(2); }
  const serialLeft = new Set(); let SERIAL_T = false;
  const CENTER_HDR = new Set(); if (hdrRow) hdrRow.cells.forEach((hc, ci4) => { if (/^(时机|宣布时机|总则|类别)$/.test(unesc(String(hc.text).replace(/<[^>]+>/g, '')).replace(/\s+/g, ''))) CENTER_HDR.add(ci4); });
  /* SD-90 序号表左对齐（2026-09-30 用户，速查第 33 条：「前面有序号的，第二列就不用再居中了……对齐的话更美观」）：
     首列每个数据格都是序号（①～⑳ 或 1～99）的表，其余列一律左对齐（SD-140 起不论长短、不论 col-center）；「—」占位仍居中（SD-35④） */
  {
    const rowsD = parsed.filter(r => !/hdr|note|premise|warn/.test(r.cls));
    const firstIsSerial = rowsD.length >= 2 && serialTable(parsed, startCol);
    if (firstIsSerial) {
      for (let k = serialColOf(parsed, startCol) + 1; k < nCols; k++) {
        if (forcedCenterCols.has(k) && CENTER_HDR.has(k)) continue;   // 2026-10-06 用户（1.2 C-1「类别」）：表头为 时机 / 宣布时机 / 总则 / 类别 且显式居中的列，序号表里照样居中
        forcedLeftCols.add(k); serialLeft.add(k); forcedCenterCols.delete(k);   // SD-140（2026-10-05 用户）：「第一列是序号的时候，后面的一列都是靠左」——不再要求有长格，显式 col-center 也让位
      }
      SERIAL_T = true;
      if (process.env.SERIAL_LOG && !PROBE) console.error('SERIAL\t' + parsed.map(r => r.cells.map(c => unesc(String(c.text).replace(/<[^>]+>/g, ''))).join('|')).slice(0, 1).join('').slice(0, 40));
    }
  }
  /* SD-84 同列统一·单句列居中（2026-09-30 用户，速查区第 24 条「渗漏场景这一列都居中」、第 25 条「第一列『动作』这一列都需要居中，
     因为后面都居中了」）：一列（含首列）每个数据格都只有一段、是一句话（句中无「。；」）、不超过约 40 字、没有分条符号 → 整列居中；
     覆盖 col-left 与「长句左齐」判定。多段、多句、列举、分条的格仍左齐。 */
  const sentCols = new Set();
  {
    const pvS = (t) => { let n = 0; for (const ch of unesc(String(t).replace(/<[^>]+>/g, '')).trim()) n += /[\u2E80-\u9FFF\uFF00-\uFFEF\u2190-\u21FF\u2200-\u22FF\u00B1\u00D7]/.test(ch) ? 2 : 1.1; return n; };
    const ok = new Array(nCols).fill(true), seen = new Array(nCols).fill(0);
    parsed.forEach((r, ri) => { if (/hdr|note|premise|warn/.test(r.cls)) return;
      r.cells.forEach((c, ck) => { if (c.head) return; const k = startCol[ri][ck];
        const t = String(c.text), pl = unesc(t.replace(/<[^>]+>/g, '')).trim();
        if (/^[—－\-–\/／无空×✕✓√?？…（）()]*$/.test(pl.replace(/\s+/g, ''))) return;   // 占位格不参与判定
        const body = pl.replace(/[。．]$/, '');
        /* 短词列举（2026-09-30 用户，速查区第 50 条「触发音响」：都是短词、不是句子 → 居中）：顿号 / 逗号 / 「或」分隔、每项 ≤ 约 15 字宽，不论总长 */
        const terms = body.split(/[、，,]|\s或\s/).map(x => x.trim()).filter(Boolean);
        const termList = terms.length >= 2 && terms.every(x => pvS(x) <= 30);
        const bad = /<br\s*\/?>/.test(t) || /[\uE001-\uE006]/.test(t) || /[。]/.test(body) || (pvS(t) > 80 && !termList) || /^([①-⑳]|\d+[.、)）]\s)/.test(pl);
        if (c.colspan !== 1) { if (bad) for (let j = k; j < k + c.colspan; j++) ok[j] = false; return; }   // 跨列格只在「不是单句」时否决所跨各列
        seen[k]++;
        if (bad) ok[k] = false; }); });
    for (let k = 0; k < nCols; k++) if (ok[k] && seen[k] >= 2) sentCols.add(k);
    if (process.env.SENT_LOG && !PROBE && sentCols.size) console.error('SENT\t' + [...sentCols].join(',') + '\t' + parsed[0].cells.map(c => unesc(String(c.text).replace(/<[^>]+>/g, ''))).join('|').slice(0, 50));
  }
  /* SD-78（2026-09-30 用户，速查区第 5 条）：整列每一格都只有一段、且按最终列宽一行排得下时，整列居中 */
  const oneLineCols = new Set();
  {
    const fv = (t) => { let n = 0; for (const ch of unesc(String(t).replace(/<[^>]+>/g, '')).trim()) n += /[\u2E80-\u9FFF\uFF00-\uFFEF\u2190-\u21FF\u2200-\u22FF\u00B1\u00D7]/.test(ch) ? 2 : /[A-Z]/.test(ch) ? 1.35 : /[a-z0-9]/.test(ch) ? 1.05 : /\s/.test(ch) ? 0.6 : 1.1; return n; };
    const okc = new Array(nCols).fill(true), seen = new Array(nCols).fill(0);
    parsed.forEach((r, ri) => { if (/hdr|note|premise|warn/.test(r.cls)) return;
      r.cells.forEach((c, ck) => { if (c.colspan !== 1 || c.head) return; const k = startCol[ri][ck]; seen[k]++;
        const segs = String(c.text).split(/<br\s*\/?>/).filter(x => x.replace(/<[^>]+>/g, '').trim());
        if (segs.length !== 1 || fv(segs[0]) * 96 * FS / 18 + 260 > W[k]) okc[k] = false; }); });
    for (let k = 1; k < nCols; k++) if (okc[k] && seen[k] >= 2) oneLineCols.add(k);
  }
  const normH = s => unesc(String(s).replace(/<[^>]+>/g, '')).replace(/[A-Za-z0-9\-（）()\s项个]/g, '');
  const parallel = parTbl || !!(hdrRow && hdrRow.cells.length >= 2 && normH(hdrRow.cells[0].text) &&
    normH(hdrRow.cells[0].text) === normH(hdrRow.cells[1].text));
  /* 末尾的通栏注释 / 警示行不单独落到下一页：最后一行数据行与它们连在一起 */
  let lastData = parsed.length - 1;
  while (lastData > 0 && (parsed[lastData].cls.includes('note') || parsed[lastData].cls.includes('warn'))) lastData--;
  const tailNote = lastData < parsed.length - 1;
  if (process.env.B_LOG && COMPACT && (parallel || longCols.has(0))) console.error('NOBOLD', parallel ? 'parallel' : 'long', String(hdrRow ? hdrRow.cells.map(c => c.text).join('/') : '').slice(0, 40));
  if (process.env.P_LOG && COMPACT) { const tw = W.reduce((a2, b2) => a2 + b2, 0);
    parsed.forEach(r => { if (/premise|note|warn/.test(r.cls)) console.error('ROWLINES', r.cls, Math.ceil(vis(r.cells[0].text) * 90 / (tw - 180)), Math.round(tw * 100 / TOTAL) + '%', unesc(String(r.cells[0].text)).replace(/<[^>]+>/g, '').trim().slice(0, 24)); }); }
  /* 首列是否为标签列（整列判定，避免同一列有的加粗有的不加粗）：六成以上的格是短标签即整列加粗 */
  const shortTxt = (txt) => String(txt).split(/<br\s*\/?>/).every(seg => {
    const pl = unesc(seg.replace(/<[^>]+>/g, '')).replace(/〔待补来源〕/g, '').trim();
    const main = /^[（(]/.test(pl) ? '' : pl.split(/[（(]/)[0];   // 只看括号前的名称；括注允许折行
    const v = vis(main);
    return v <= 30 && !(/[，。；]/.test(main) && v > 20);
  });
  let fcN = 0, fcS = 0;
  parsed.forEach((r, ri) => { if (/hdr|note|premise|warn/.test(r.cls)) return;
    r.cells.forEach((c, ck) => { if (startCol[ri][ck] === 0 && c.colspan === 1 && !c.head) { fcN++; if (shortTxt(c.text)) fcS++; } }); });
  const firstIsLabel = fcN > 0 && (fcS >= 0.6 * fcN || forcedCenterCols.has(0));   // 首列显式 col-center：按标签列居中加粗（SD-104）
  if (process.env.FC_LOG && nCols > 1 && (!firstIsLabel || parallel)) console.error('FCLEFT', parallel ? 'parallel' : 'nolabel', fcS + '/' + fcN, String(hdrRow ? hdrRow.cells.map(c => c.text).join(' / ') : '').replace(/<[^>]+>/g, '').slice(0, 50), '||', unesc(String((parsed.find(r => !/hdr|note|premise|warn/.test(r.cls)) || {cells:[{text:''}]}).cells[0].text)).replace(/<[^>]+>/g, '').slice(0, 30));
  /* 2026-10-16（待改清单第 6 / 16 条）：TBL_DUMP=文件 时逐表写出排版结果（每格对齐、各段前缀、列宽占比），供两本同表对比（check_pair.py） */
  const DUMP = (process.env.TBL_DUMP && !PROBE) ? [] : null;
  const CELLS_T = (CELL_DUMP_F && !PROBE) ? [] : null;
  const trs = parsed.map((r, ri) => {
    const isHdr = r.cls.includes('hdr');
    const isNote = r.cls.includes('note');
    const isPre = r.cls.includes('premise');
    const isWarn = r.cls.includes('warn');
    const isPriority = r.cls.includes('priority');
    /* 黄色只用于显式标记的最高优先级整行 / 整项；红色仍只用于行内限制、警戒和关键动作。 */
    const fill = isHdr ? HDR_F : (isWarn || isPriority) ? PRIORITY_F : isPre ? PRE_F : isNote ? NOTE_F : (ri % 2 ? ALT : 'FFFFFF');
    const firstAllLabel = parsed.every((r2, ri2) => /hdr|note|premise|warn/.test(r2.cls) || r2.cells.every((c2, k2) => {
      if (startCol[ri2][k2] !== 0 || c2.colspan !== 1) return true;
      let t2 = unesc(String(c2.text).replace(/<br\s*\/?>/g, '').replace(/<[^>]+>/g, ''));
      for (let q = 0; q < 3; q++) t2 = t2.replace(/[（(][^（）()]*[）)]/g, '');
      return vis(t2.trim()) <= 30 && !/[，。；]/.test(t2); }));   // 首列每格去掉括注后都是短标签：括注再长也整列居中（R2）
    const cells = r.cells.map((c, ck) => {
      const ci = startCol[ri][ck];
      const dumpP = DUMP ? [] : null;
      const cellItems = (CELL_DUMP_F && !PROBE) ? [] : null;
      let w = 0;
      for (let k = 0; k < c.colspan; k++) w += W[Math.min(ci + k, nCols - 1)];
      const isFirstCol = (ci === 0) && !isPre && !isNote && !isWarn;
      /* 表头、数字列、项目 / 参数名称等短文本列整列居中；说明类长列左对齐 */
      const shortCell = (txt) => String(txt).split(/<br\s*\/?>/).every(seg => {
        const pl = unesc(seg.replace(/<[^>]+>/g, '')).trim();
        const v = vis(pl);
        return v <= 30 && !(/[，。；]/.test(pl) && v > 20);
      });
      const placeholder = /^\s*(—|－|-|\/|)\s*$/.test(unesc(String(c.text).replace(/<[^>]+>/g, '')));
      /* 首列标签格：加粗、不标红（红色只留给数值与禁令） */
      const labelCol = isFirstCol && !parallel && c.colspan === 1 && nCols > 1 && firstIsLabel;
      const boldFirst = isFirstCol && !parallel && c.colspan === 1 && nCols > 1;   // 用户 2026-10-03：每张表第一列一律加粗（并列对比表除外）；不标红仍只对标签列
      /* R2：首列短标签（括号前名称短）一律居中，括注折成多行也不改左对齐（用户 2026-09-29：速查区第 93 条 MOC / OCA） */
      const labelShort = labelCol && (() => {
        let t = unesc(String(c.text).replace(/<br\s*\/?>/g, '').replace(/<[^>]+>/g, '')).replace(/〔待补来源〕/g, '');
        for (let k = 0; k < 3; k++) t = t.replace(/[（(][^（）()]*[）)]/g, '');
        return vis(t.trim()) <= 30 && !/[，。；]/.test(t); })();
      let rawParas = String(c.text).split(/<br\s*\/?>/);
      const plainParas = rawParas.map(seg => unesc(seg.replace(/<[^>]+>/g, '')).trim());
      const contentParas = plainParas.filter(Boolean);
      const enumN2 = contentParas.filter(p => /^([①-⑳]|\d+[.、)）]|[a-zA-Z][)）]|第 ?\d+ ?[条步])/.test(p)).length;
      const parentFlags = plainParas.map((p, pi) => {
        const body = p.replace(/[：:]$/, '');
        return pi < plainParas.length - 1 && /[：:]$/.test(p) && vis(p) <= 70 && !/[，。；]/.test(body);
      });
      const semMarked = /[\uE001-\uE006]/.test(String(c.text));
      const hierarchy = !c.cmpShared && !semMarked && !isHdr && !c.head && rawParas.length >= 3 && parentFlags.some(Boolean)
        && !plainParas.slice(1).some(p => /^[①-⑳]\s*/.test(p));
      /* SD-78（2026-09-30 用户，速查区第 8 / 12 / 15 条）：同一格内 ≥ 2 条彼此独立的并列句（原文以 <br> 分开）→ 每条前加「•」、悬挂缩进、左齐。
         已有编号（①②③ / 1. / A-1）、【机型】开头、首段以「：」引出（SD-75 父子层级）、括注续行的，不加；只有一句的格子不加。 */
      const bulletCell = false && !hierarchy && !isHdr && !c.head && !labelCol && !isNote && !isPre && !isWarn
        && contentParas.length >= 2 && contentParas.length === plainParas.length
        && !contentParas.some(p => /^([①-⑳]|\d+[.、)）]\s|【|[A-Z]-\d+|第 ?\d+ ?[条步]|注[：:]|[（(]|[▪•·–—-]\s)/.test(p))
        && !/[：:]$/.test(contentParas[0])
        && contentParas.some(p => vis(p) > 20)
        && contentParas.every(p => vis(p) >= 12);   // 用户 2026-09-30：加点只限长的、语义并列的句子——每条 ≥ 约 6 个汉字、至少一条 > 约 10 个汉字；「20s」这类标签 + 说明、短状态词不加   // 有特别短的段（「20s」这类时刻 / 标签，< 约 4 个汉字）时是「标签 + 说明」，不是并列句，不加点   // 每条都很短（≤ 约 8 个汉字，如「ALTN 电门亮 / ON 指示可见」）时不加点，保持居中
      if (process.env.HIER_LOG && hierarchy) console.error('HIERARCHY', TBL_IDX, ci + 1, contentParas[0] || '');
      /* 同一语义列保持同一种对齐，避免短格居中、长格左齐形成锯齿。
         父子层级本身依靠悬挂缩进表达，始终左齐；独立占位符仍居中。 */
      const forceLeft = c.colspan === 1 && forcedLeftCols.has(ci);
      const forceCenter = c.colspan === 1 && forcedCenterCols.has(ci);
      const longLeft = !isHdr && !c.head && !placeholder && ci > 0 && (c.colspan === 1 ? longParaCols.has(ci) : !!c.longPara);
      /* 用户 2026-10-04 样本：加圆点的列靠左，不加圆点的数据格一律居中（长短不论）；显式 col-left、序号表（A7）、父子层级除外 */
      /* 用户 2026-10-04（1.5 B-2）：一格内 ≥ 2 条编号项（①② / 1. 2.）且有长句的，是步骤说明，不当普通数据格居中 */
      const numList = !isHdr && !c.head && contentParas.some(p => /^([①-⑳]|\d{1,2}[.、)）](?!\d))\s*\S/.test(p));   // 用户 2026-10-04：「前面有序号的都统一靠左，不居中」（取代「≥ 2 条且有长句」）
      if (process.env.NUM_LOG && numList && !semMarked && !hierarchy) console.error('NUMLIST', TBL_IDX, ci + 1, contentParas.length, Math.max(...contentParas.map(vis)), contentParas[0].slice(0, 30));
      const plainCenter = !isHdr && !c.head && ci > 0 && !semMarked && !hierarchy && !forceLeft && !(numList && !process.env.DOC_NUM_CENTER) && !(c.colspan === 1 && serialLeft.has(ci)) && !process.env.DOC_F12_LEFT;
      if (process.env.TXT_LOG && plainCenter && !placeholder && !isNote && !isPre && !isWarn && ci === nCols - 1 && c.colspan === 1) console.error('TXTCOL\t' + TBL_IDX + '\t' + (hdrRow ? unesc(String((hdrRow.cells[hdrRow.cells.length - 1] || {}).text || '').replace(/<[^>]+>/g, '')) : '') + '\t' + (hdrRow ? unesc(hdrRow.cells.map(x => String(x.text).replace(/<[^>]+>/g, '')).join(' / ')) : '') + '\t' + unesc(String(c.text).replace(/<br\s*\/?>/g, ' ¦ ').replace(/<[^>]+>|[\uE001-\uE006]/g, '')));
      const center0 = !(c.leftUniq && !isHdr && !c.head) && !(blkLeft.has(ci) && !isHdr && !c.head) && !(SERIAL_T && ci > 0 && !isHdr && !c.head && !placeholder && !isNote && !isPre && !isWarn && !(CENTER_HDR.has(ci) && forcedCenterCols.has(ci))) && !(numList && ci > 0 && !process.env.DOC_NUM_CENTER) && (plainCenter || !longLeft && (isHdr || c.head || placeholder || (!hierarchy && forceCenter) || (!hierarchy && !semMarked && (() => { for (let j = ci; j < ci + c.colspan; j++) if (!sentCols.has(j) || serialLeft.has(j)) return false; return true; })())
        || (!forceLeft && !hierarchy && ((labelShort && (!longCols.has(ci) || firstAllLabel)) || (c.colspan === 1 && (semanticCenterCols.has(ci) || oneLineCols.has(ci)))
          || (labelCol && !longCols.has(ci)) || ((COMPACT || FIT_ALL)
          ? (!isNote && !isPre && !isWarn &&
               (c.colspan === 1 ? !longCols.has(ci) : shortCell(c.text)))
          : ((c.colspan === 1 && (centerCols.has(ci) || narrowSet.has(ci)))
             || (isFirstCol && c.colspan === 1)))))));   // SD-132：带序号的一律靠左（4.9 液压表「① … ② …」连写格曾经从别的分支被居中）
      /* SD-207（2026-10-17 用户，速查 344「第一列统一居中」）：首列一律居中——取消 A2「首列是长句 / 完整条件句的左对齐」例外（与 C25「首列不靠左」冲突）；父子层级格、注 / 前提行除外 */
      const center = c.modelRowStyle ? c.modelRowStyle === 'center' : center0 || (boldFirst && !hierarchy && !semMarked && !isNote && !isPre && !isWarn && !process.env.DOC_FIRST_LONG_LEFT);
      if (process.env.AUDIT_LOG && !isHdr && !c.head && !isNote && !isPre && !isWarn) { const t0 = String(c.text); console.error('AUD\t' + TBL_IDX + '\t' + ci + '\t' + c.colspan + '\t' + nCols + '\t' + (placeholder ? 'ph' : /\uE001/.test(t0) ? 'dot' : /\uE005|\uE002/.test(t0) ? 'sub' : center ? 'c' : 'l') + '\t' + (serialLeft.size ? "S" : "-") + '\t' + (hdrRow ? unesc(String(((hdrRow.cells.find((h, hk) => startCol[parsed.indexOf(hdrRow)][hk] === ci)) || {}).text || '').replace(/<[^>]+>/g, '')) : '') + '\t' + unesc(t0.replace(/<br\s*\/?>/g, ' ¦ ').replace(/<[^>]+>|[\uE001-\uE006]/g, '')).slice(0, 60)); }
      /* 首列序号格：原先因圈码字形回退到无粗体字体而改排阿拉伯数字；SD-76 全书统一 Songti SC 后圈码有粗体字形，
         2026-09-30 用户「统一序号」：表格与正文一律保留 ①②③（设 SERIAL_ARABIC=1 可恢复旧做法） */
      const serial = process.env.SERIAL_ARABIC && isFirstCol && /^\s*(<strong>)?\s*[\u2460-\u2473]\s*(<\/strong>)?\s*$/.test(String(c.text));
      if (serial) c = Object.assign({}, c, { text: String(String(c.text).replace(/<[^>]+>/g, '').trim().charCodeAt(0) - 0x245F) });
      /* 括注整句另起一行（用户 2026-10-03，1.6 慢车表「空中结冰环境（发动机防冰开且无进近形态时）」）：
         居中格里「名称（括注）」一行排不下时，括注不在中间断开，整句另起一行、同样居中；名称本身排得下才拆 */
      if (center && !hierarchy && !semMarked && !isNote && !isPre && !isWarn) {
        const fvw = (t) => { let n = 0; for (const ch of unesc(String(t).replace(/<[^>]+>/g, '')).trim()) n += /[\u2E80-\u9FFF\uFF00-\uFFEF\u2190-\u21FF\u2200-\u22FF\u00B1\u00D7]/.test(ch) ? 2 : /[A-Z]/.test(ch) ? 1.35 : /[a-z0-9]/.test(ch) ? 1.05 : /\s/.test(ch) ? 0.6 : 1.1; return n * 96 * FS / 18 * 0.93 + 260; };   // 2026-10-07 实测校准：原估算比实际宽约 9%（速查「座舱高度约机场标高 + 1000ft，压差 ≈ 4psi」排得下却被拆成两段），乘 0.93 仍留余量
        const split = [];
        rawParas.forEach(seg => {
          /* 语义断点（用户 2026-10-03，速查 155）：一行排不下时，依次在「（括注」「 + 」「 → 」「，」处断开，前后两段各自排得下；
             「（含）」这类 ≤ 3 字的短括注不拆，紧跟前文 */
          const tagsOk = (t) => (t.match(/<[^/][^>]*>/g) || []).length === (t.match(/<\/[^>]+>/g) || []).length;
          let done = false;
          if (fvw(seg) > w) {
            const k = seg.lastIndexOf('（'), tailP = k > 0 ? unesc(seg.slice(k).replace(/<[^>]+>/g, '')).trim() : '';
            const cands = [];
            if (k > 0 && /^（[^（）]{4,}）$/.test(tailP)) cands.push([k, k]);
            for (const re of [/\s\+\s/g, /\s→\s/g]) { let m; while ((m = re.exec(seg))) cands.push([m.index, m.index + 1]); }
            { const re = /，/g, cm = []; let m; while ((m = re.exec(seg))) cm.push([m.index + 1, m.index + 1]);
              const mid = seg.length / 2; cm.sort((x, y) => Math.abs(x[0] - mid) - Math.abs(y[0] - mid)); cands.push(...cm); }   // 逗号取最靠近中间的，两行均衡
            for (const [a, b] of cands) {
              const h = seg.slice(0, a).trimEnd(), t = seg.slice(b).trimStart();
              const hp = unesc(h.replace(/<[^>]+>/g, '')).trim();
              if (hp.length >= 2 && fvw(h) <= w && fvw(t) <= w && tagsOk(h) && tagsOk(t) && !/[（]/.test(hp.replace(/（[^）]*）/g, ''))) {
                split.push(h, t); done = true; if (process.env.PAREN_LOG) console.error('PAREN', TBL_IDX, hp, '|', unesc(t.replace(/<[^>]+>/g, ''))); break; }
            }
          }
          if (!done) split.push(seg); });
        rawParas = split;
      }
      /* 末行孤字兜底（fit_fix 写入 C:）：这一格收紧字距，1 级 -0.3pt、2 级 -0.5pt */
      const cellCS = (() => { const lst = CONDENSE.get(tblSig); if (!lst) return 0;
        const nt = unesc(String(c.text).replace(/<[^>]+>/g, '')).replace(/[^\p{L}\p{N}]/gu, '');
        const hit = lst.find(([fk]) => fk && nt.startsWith(fk)); return hit ? ([0, -6, -10, -14, -18][Math.min(4, hit[1])]) : 0; })();   // 2026-10-06：末行孤字收紧字距 2 级 → 4 级（占满版心、没法加宽的表）
      let leadSeen = false, leadNum = false;   // SD-180：本格前面出现过引导语；引导语本身是否带编号
      /* SD-191（2026-10-16 用户：「所有父子关系父前面也加小圆点吧这样子跟其他并列条目统一」→ Claude 建议分情况）：
         格内一级条目（「•」并列条目 + 引导语父项）≥ 2 个时，父项也加「•」与并列条目同级；只有一个父项单独引出分项时仍不加点。DOC_LEAD_DOT=0 关闭 */
      const NUM_RE = /^\s*(<[^>]+>\s*)*[\u2460-\u2473]/;
      const topCnt = rawParas.reduce((n0, sg, pj) => { const m0 = (sg.match(/^[\uE001-\uE006]+/) || [''])[0], body = sg.slice(m0.length);
        const nm = ((rawParas[pj + 1] || '').match(/^[\uE001-\uE006]+/) || [''])[0];
        const par = /[：:]\s*(<\/[^>]+>\s*)*$/.test(body) && pj + 1 < rawParas.length && !NUM_RE.test(body)
          && (nm.startsWith('\uE002') || nm === '\uE005' || c.cmpShared || NUM_RE.test(String(rawParas[pj + 1]).replace(/^[\uE001-\uE006]+/, '')));   // 与下面 parentSeg 判定一致；带编号的引导语不算
        return n0 + ((m0 === '\uE001' || par) ? 1 : 0); }, 0);
      const leadDot = !LEAD_OLD && !hierarchy && process.env.DOC_LEAD_DOT !== '0' && (!process.env.DOC_LEAD_LONE_NODOT || (!SERIAL_T && topCnt >= 2));   // SD-278（2026-11-30 用户，App 51 批注 1.2.3 / 1.2.4）：全书父项一律「•」、子项「–」——单个引导语、序号表里的引导语也加点（取代 SD-180「引导语不加点」与 SD-140 序号表父项不加点）；DOC_LEAD_LONE_NODOT=1 退回
      /* SD-255：两型列加点格。格里已有分项标记（•/–/悬挂）的按标记排，只给无标记的首段补「•」；整格无标记的（粗体「小标题：」各段、未经分项的格），
         每段并列项都加「•」，「但 / 或 / 而…」延续句、「注：」、括注续行不加；①② / 1. / 第 N 步： 编号列表格（≥ 2 段编号）编号本身就是标记，靠左不另加点 */
      const modelDots = new Set();
      if (c.modelRowStyle === 'bullet') { const pl0 = (seg) => unesc(String(seg).replace(/<[^>]+>|[\uE001-\uE006]/g, '')).trim();
        const ne = rawParas.map((seg, i) => [i, pl0(seg)]).filter(x => x[1]);
        const numRe = /^([\u2460-\u2473]|\d{1,2}[.、)）](?!\d)|第 ?\d+ ?[条步][：:])/;   // 编号列表：首段编号、且 ≥ 2 段编号（单独一句「第 2 步对应…」是普通句子，照样加点）
        if (ne.length && !(numRe.test(ne[0][1]) && ne.filter(x => numRe.test(x[1])).length >= 2)) {
          if (semMarked) modelDots.add(ne[0][0]);
          else ne.forEach(([i, p0], n) => { if (n === 0 || !/^(但|但是|因此|所以|即(?!使)|其中|否则|此时|然后|随后|并且|而且|而|且|或|→|注[：:]|[（(])/.test(p0)) modelDots.add(i); }); } }
      const paras = rawParas.map((seg, pi) => {
        const hasParent = parentFlags.slice(0, pi + 1).some(Boolean);
        const mk = (seg.match(/^[\uE001-\uE006]+/) || [''])[0]; seg = seg.slice(mk.length);
        /* 父项加粗（用户 2026-10-03「父子关系，父都加粗加黑」）：以「：」结尾、下一段是子项（– / 编号子项 / 层级子段）的那一段 */
        const nmk = ((rawParas[pi + 1] || '').match(/^[\uE001-\uE006]+/) || [''])[0];
        const parentSeg = hierarchy ? !!parentFlags[pi]
          : (/[：:]\s*(<\/[^>]+>\s*)*$/.test(seg) && pi + 1 < rawParas.length && (nmk.startsWith('\uE002') || nmk === '\uE005' || c.cmpShared
             || (!LEAD_OLD && /^\s*(<[^>]+>\s*)*[\u2460-\u2473]/.test(String(rawParas[pi + 1]).replace(/^[\uE001-\uE006]+/, '')))));   // SD-180：源文件直接写的「引语：」+「① …」行也算引导语   // 对照表共有格不分层，但父项照样加粗（噜噜 M14-L005）
        /* SD-180 版式体系（2026-10-13 用户「按照你的方案优化」）：引导语（父项）不加点、深蓝加粗当小标题；分项「–」缩进一级、折行对齐文字；
           无引导语的并列条目「•」悬挂不变。DOC_LEAD=old 退回 SD-93 / 10-04 写法（父项「•」、子项与圆点对齐） */
        const leadSeg = !LEAD_OLD && parentSeg && !isHdr && !c.head && !labelCol;
        const isNumSeg = /^\s*(<[^>]+>\s*)*[\u2460-\u2473]/.test(seg);
        /* 2026-10-14 校对（4.3）：引导语本身带编号（「② 评估是否脱离跑道：」）时，后面的 ③④ 是它的同级，不缩进；遇到普通段落（非分项、非编号）就结束该引导语的范围 */
        const numUnderLead = !LEAD_OLD && leadSeen && !leadNum && !leadSeg && (mk === '\uE005' || (mk !== '\uE001' && isNumSeg));   // 引导语后的 ①② 步骤与「–」分项同级缩进
        if (leadSeg) { leadSeen = true; leadNum = isNumSeg; }
        else if (!isNumSeg && !mk.startsWith('\uE002') && mk !== '\uE005') leadSeen = false;
        const prefix = (SERIAL_T && ci > 0) ? ((leadSeg && leadDot && !isNumSeg) ? '• ' : (mk.startsWith('\uE002') || (hierarchy && !parentFlags[pi] && hasParent)) ? '– ' : '') :   // SD-140：序号表其余列不加「•」，子项「–」保留
          leadSeg ? ((leadDot && !isNumSeg) ? '• ' : '') :
          hierarchy ? (parentFlags[pi] ? '• ' : (hasParent ? '– ' : '')) :   /* 父项统一「•」（Muse M5-149 / 258，2026-10-01） */ mk === '\uE001' ? '• ' : mk.startsWith('\uE002') ? '– ' : '';
        const prefix2 = c.modelRowStyle === 'center' ? '' : modelDots.has(pi) ? '• ' : (prefix === '– ' && /^\s*(<[^>]+>\s*)*([\u2460-\u2473]|\d+[.、)）])/.test(seg)) ? '' : prefix;   // ① 子项已编号不加短线
        const CHW = FS * 10;   // 一个汉字宽（twip）
        const childInd = LEAD_OLD ? null : prefix === '– ' ? (prefix2 ? { left: Math.round(CHW * 1.75), hanging: Math.round(CHW * 0.85) } : { left: Math.round(CHW * 0.9) }) : null;
        const paragraphCenter = c.modelRowStyle ? center : /(^|\s)center(\s|$)/.test(c.cls || '') && !longLeft || (!(hierarchy || semMarked) && center);
        if (dumpP) dumpP.push((paragraphCenter ? 'C' : 'L') + (prefix2 || '').trim());
        if (cellItems) cellItems.push({
          role: (leadSeg || parentSeg) ? 'parent' : numUnderLead ? 'num' : (mk.startsWith('\uE002') || (hierarchy && !parentFlags[pi] && hasParent)) ? 'sub' : mk === '\uE001' ? 'item' : 'plain',
          level: (prefix === '– ' || numUnderLead) ? 1 : 0, bullet: (prefix2 || '').trim(),
          align: paragraphCenter ? 'center' : 'left',
          bold: !!(isHdr || c.head || labelCol || boldFirst || parentSeg), lead: !!leadSeg,
          hang: prefix2 === '• ' ? 'bullet' : prefix2 === '– ' ? 'child' : prefix === '– ' ? 'child' : numUnderLead ? 'num' : 'none',
          html: seg.trim() });
        return new ParagraphX({
          /* 第一列（项目名 / 标签列）加粗，让表头行与首列都醒目；首列为长句列时不加粗 */
          children: runs(prefix2 + seg.trim(), { inTable: true, noRed: labelCol, bold: isHdr || c.head || labelCol || boldFirst || parentSeg, size: FS, cs: cellCS, ...(leadSeg && !BW ? { color: LEAD_C } : {}) }),
          spacing: shrinkLv >= 5 ? { before: 0, after: 0, line: LN } : shrinkLv === 4 ? { before: 10, after: 10, line: LN } : { before: 20, after: 20, line: LN },   // 2026-10-23：4 级（8pt 收行距）格内段间距减半而不是清零——清零让 3→4 级表高骤减约 23%（实测），中间少了一档   // 4 级（one-page 超大表）：格内段间距取 0（1.4 D-2 约 70 段，段间距合计约 140pt）
          indent: c.modelRowStyle === 'center' ? undefined : modelDots.has(pi) ? { left: 0, hanging: 120 } : leadSeg ? ((leadDot && !isNumSeg) ? { left: 0, hanging: 120 } : { left: 0 }) : childInd ? childInd : numUnderLead ? { left: Math.round(CHW * 2.2), hanging: Math.round(CHW * 1.3) } : hierarchy ? { left: 0, hanging: 120 } : (mk === '\uE001' || mk.startsWith('\uE002')) ? { left: 0, hanging: 120 } : mk === '\uE006' ? { left: 200, hanging: 200 } : undefined,   // 用户 2026-10-04 样本：子项「–」与圆点对齐（都悬挂在左留白），子项文字与父项文字对齐；编号子项、单句同一起点（SD-180 起子项缩进一级，DOC_LEAD=old 时仍按此）   // 悬挂圆点（2026-10-03）：「•」挂在左留白里，文字与单句、普通格同一起点；子项「–」/ 编号统一缩进 320
          keepNext: false,   // SD-218（2026-10-21）：表格行内不设「与下段同页」——LibreOffice 见到就整表不拆、并与下文连成一串整体下移；断点改由 fit_fix 按实测修（原：表头 / 前提 / 整表同页 / 首尾防孤行 / 表后注 / KEEP_LAST）
          /* 单格居中（<td class="center">，2026-10-01 用户，速查 120「条件」跨列格）优先于列规则 */
          alignment: paragraphCenter ? AlignmentType.CENTER : undefined
        });
      });
      const borders = {
        top: { style: BorderStyle.SINGLE, size: 2, color: LINE },
        bottom: { style: BorderStyle.SINGLE, size: 2, color: LINE },
        left: (isWarn || isPriority) ? { style: BorderStyle.SINGLE, size: 14, color: PRIORITY_BAR_C }
             : isPre  ? { style: BorderStyle.SINGLE, size: 14, color: PRE_BAR_C }
             : isNote ? { style: BorderStyle.SINGLE, size: 14, color: NOTE_BAR }
                      : { style: BorderStyle.SINGLE, size: 2, color: LINE },
        right: { style: BorderStyle.SINGLE, size: 2, color: LINE }
      };
      /* 第 7 条（2026-10-16）：源文件手工 <br> 分成两段、合起来按当前格宽一行排得下 → 记 br，check_pair 报「多余手工换行」候选 */
      const brSeg = String(c.text).split(/<br\s*\/?>/).map(x => unesc(x.replace(/<[^>]+>/g, '').replace(/[\uE001-\uE006]/g, '')).trim()).filter(Boolean);
      const brFit = DUMP && brSeg.length === 2 && !isHdr && !isNote && !isPre && !isWarn && (() => { let n = 0; for (const ch of brSeg.join(' ')) n += /[\u2E80-\u9FFF\uFF00-\uFFEF\u2190-\u21FF\u2200-\u22FF\u00B1\u00D7]/.test(ch) ? 2 : /[A-Z]/.test(ch) ? 1.35 : /[a-z0-9]/.test(ch) ? 1.05 : /\s/.test(ch) ? 0.6 : 1.1;
        return n * 96 * FS / 18 * 0.93 + 260 <= w; })();
      if (cellItems) CELLS_T.push({ r: ri, c: ci, cs: c.colspan, rs: c.rowspan || 1, h: isHdr ? 1 : 0, kind: isHdr ? 'hdr' : isNote ? 'note' : isPre ? 'premise' : isWarn ? 'warn' : isPriority ? 'priority' : (r.cells.length === 1 && c.colspan >= nCols) ? 'group' : 'data',
        ghost: r.cls.includes('ghost'), zebra: !!(ri % 2) && !isHdr && !isNote && !isPre && !isWarn && !isPriority,
        shared: !!c.cmpShared, hl: /(^|\s)hl(\s|$)/.test(c.cls || ''), hlb: /(^|\s)hlb(\s|$)/.test(c.cls || ''), hierarchy: !!hierarchy,
        t: unesc(String(c.text).replace(/<[^>]+>/g, '').replace(/[\uE001-\uE006]/g, '')).replace(/\s+/g, ' ').trim(), items: cellItems });
      if (DUMP) DUMP.push({ r: ri, c: ci, cs: c.colspan, h: isHdr ? 1 : 0, ...(brFit ? { br: brSeg } : {}), t: unesc(String(c.text).replace(/<[^>]+>/g, '').replace(/[\uE001-\uE006]/g, '')).replace(/\s+/g, ' ').trim().slice(0, 60), p: dumpP });
      return new TableCell({
        width: { size: w, type: WidthType.DXA },
        columnSpan: c.colspan > 1 ? c.colspan : undefined,
        rowSpan: c.rowspan > 1 ? c.rowspan : undefined,
        /* SD-99 单格标黄（<td class="hl">）：只标需要特别注意的那一两格，不整行铺黄 */
        shading: { type: ShadingType.CLEAR, color: 'auto', fill: /(^|\s)hl(\s|$)/.test(c.cls || '') ? PRIORITY_F : /(^|\s)hlb(\s|$)/.test(c.cls || '') ? C(PAL.hlb || 'DCE9F7', 'EDEDED') : fill },   // hlb：整格淡蓝底（速查 48 主 / 备用行）
        borders,
        margins: (PAIR_MODE && paras.length && paras.every(p => PARA_OPTS.has(p) && PARA_OPTS.get(p).alignment === AlignmentType.CENTER)) ? { top: CM, bottom: CM, left: 130, right: 130 } : { top: CM, bottom: CM, left: 170, right: 90 },   // 用户 2026-10-03 悬挂圆点：左留白 150，圆点挂在留白里，全表文字起始位置一致   // 2026-10-23（SD-230）：两表并排（TABPAIR）里整格居中的格左右留白对称（总量不变），窄列居中不再偏右；全书其他表不动（全书改会让 T16 误判）
        verticalAlign: VerticalAlign.CENTER,   // 用户 2026-09-29：内容尽量靠表格中心（纵向居中），排版更舒服
        children: cellImgParas(c.text) || (paras.length ? paras : [new ParagraphX('')])
      });
    });
    return new TableRow({ tableHeader: ri < lead && parsed.slice(0, lead).some(r2 => r2.cls.includes('hdr')) && !parsed[ri].cls.includes('ghost'), cantSplit: true, children: cells });   // SD-218（2026-10-21 用户）：续页重复表头   // 不重复表头（用户要求，2026-09-28）
  });
  /* 固定列宽：Word 默认「根据内容自动调整」会改写按内容算好的列宽，导致首列等短列被拉宽 */
  if (CELLS_T) { const bm = String(CUR_BLK || '').match(/^BLK_(\d+)_(\d+)_N(\d+)$/), kk = bm ? bm[1] + '.' + bm[2] + ' ' + bm[3] : (CUR_BLK || null);
    const hr0 = parsed.find(r => r.cls.includes('hdr')), part = FORCE_BRK || !!(hr0 && hr0.cls.includes('ghost')) ? 1 : 0;   // 拆成几截 / 注行拆段的后几段：part > 0，与第一段同一 ti
    if (!part) BLK_TI.set(kk, (BLK_TI.get(kk) || 0) + 1);
    const tcls = (String(html).match(/^\s*<table[^>]*class="([^"]*)"/) || [])[1] || '';
    const wSrc = []; if (hr0) { let c0 = 0; hr0.cells.forEach(hc => { const m = String(hc.cls || '').match(/(^|\s)w-(\d+)(?=\s|$)/); for (let q = 0; q < hc.colspan; q++) wSrc[c0 + q] = m && hc.colspan === 1 ? +m[2] : null; c0 += hc.colspan; }); }
    const hdrTxt = hr0 ? hr0.cells.map(hc => unesc(String(hc.text).replace(/<[^>]+>/g, ''))) : [];
    const compare = hdrTxt.filter(t => /737\s*-?\s*(NG|8|MAX)/i.test(t)).length >= 2 || parsed.some(r => r.cells.some(c => c.cmpShared));
    const cols = []; for (let k = 0; k < nCols; k++) { const dc = CELLS_T.filter(c => c.c === k && c.cs === 1 && c.kind === 'data' && !c.ghost && c.items.length);
      const al = dc.map(c => c.items[0].align), ctr = al.filter(a => a === 'center').length;
      const hc = hr0 ? hr0.cells.find((h, i, arr) => { let x = 0; for (let j = 0; j < i; j++) x += arr[j].colspan; return x === k; }) : null;
      cols.push({ align: dc.length ? (ctr * 2 >= al.length ? 'center' : 'left') : null, bullet: dc.some(c => c.items.some(it => it.bullet === '•')), label: k === 0 && !!firstIsLabel && !parallel, src: hc ? String(hc.cls || '').trim() : '' }); }
    require('fs').appendFileSync(CELL_DUMP_F, JSON.stringify({ k: kk, ti: Math.max(0, (BLK_TI.get(kk) || 1) - 1), part, src: TBL_IDX, cls: tcls, parallel: !!parallel, seqTable: !!SERIAL_T, compare, nCols,
      w: W.map(x => Math.round(x * 1000 / TOTAL) / 10), tw: Math.round(W.reduce((a, b) => a + b, 0) * 1000 / TOTAL) / 10, wSrc, cols, before: (TBL_META && !part) ? TBL_META.before : [], after: (TBL_META && !part) ? TBL_META.after : [], splitAt: (TBL_META && !part) ? TBL_META.splitAt : [], mid: (TBL_META && !part) ? (TBL_META.mid || []) : [], cells: CELLS_T }) + '\n'); }
  if (DUMP) { const sw = W.reduce((a, b) => a + b, 0); require('fs').appendFileSync(TBL_DUMP_F, JSON.stringify({ t: TBL_IDX, w: W.map(x => Math.round(x * 1000 / TOTAL) / 10), tw: Math.round(sw * 1000 / TOTAL) / 10, cells: DUMP }) + '\n'); }
  /* 第 109 条（用户 2026-10-20，速查 287 页）：图表并排时右（左）栏里的表占满所在栏——多出的宽度按各列现宽比例分给非首列 */
  if (SIDE_FILL) { const sumW = W.reduce((a, b) => a + b, 0);
    /* 2026-10-22（用户：完整版第 30 条 / 速查第 38 条「表格宽度间隔空白区域过大」；「规则一直是在不增加行数的情况下，尽量以文字的多少来灵活处理表格的宽度」）：
       并排栏里的表也按 SD-144 按内容定宽、不拉伸（原「表占满所在栏」是 1020R1 第 109 条的实现细节，不是用户规则，已取消）；
       多出的宽度留在整组外侧，图紧挨表排，表与图之间不留空 */
    const cap = sumW, extra = 0;
    SIDE_SLACK = Math.max(0, TOTAL - Math.max(sumW, Math.min(TOTAL, cap)));
    if (extra > 0 && W.length >= 2) { const rest = W.slice(1).reduce((a, b) => a + b, 0); let left = extra;
      for (let k = 1; k < W.length; k++) { const d = k === W.length - 1 ? left : Math.floor(extra * W[k] / rest); W[k] += d; left -= d; } } }
  const tblObj = new Table({ layout: TableLayoutType.FIXED, columnWidths: W, width: { size: W.reduce((a,b)=>a+b,0), type: WidthType.DXA }, rows: trs.filter((_, ri) => !/(^|\s)ghost(\s|$)/.test(parsed[ri].cls || '')) });   // ghost 表头不印
  if (!PROBE && (BRKSIG.has(tblSig) || FORCE_BRK)) BRK_TABLES.add(tblObj);   // SD-218：fit_fix 判定要整表移到下一页（或大表拆开后的后半）
  return tblObj;
}

function mdTable(rows) {
  const n = Math.max(...rows.map(r => r.length));
  const W = []; for (let i = 0; i < n; i++) W.push(Math.floor(TOTAL / n));
  W[n - 1] = TOTAL - W.slice(0, n - 1).reduce((a, b) => a + b, 0);
  const trs = rows.map((cells, ri) => new TableRow({
    tableHeader: false, cantSplit: true,   // 跨页不重复表头（用户 2026-10-03）
    children: Array.from({ length: n }, (_, ci) => new TableCell({
      width: { size: W[ci], type: WidthType.DXA },
      shading: { type: ShadingType.CLEAR, color: 'auto', fill: ri === 0 ? HDR_F : (ri % 2 ? ALT : 'FFFFFF') },
      borders: {
        top: { style: BorderStyle.SINGLE, size: 2, color: LINE }, bottom: { style: BorderStyle.SINGLE, size: 2, color: LINE },
        left: { style: BorderStyle.SINGLE, size: 2, color: LINE }, right: { style: BorderStyle.SINGLE, size: 2, color: LINE }
      },
      margins: { top: 60, bottom: 60, left: 90, right: 90 },
      verticalAlign: VerticalAlign.TOP,
      children: [new ParagraphX({
        children: runs(cells[ci] || '', { bold: ri === 0, size: 18 }),
        spacing: { before: 20, after: 20, line: 270 }
      })]
    }))
  }));
  return new Table({ columnWidths: W, width: { size: TOTAL, type: WidthType.DXA }, rows: trs });
}

/* ---------- 解析 markdown ---------- */
let rawSrc = fs.readFileSync(SRC, 'utf8');
/* SD-209 N5（2026-10-19）：标题行末「{★}」「{★★}」= 条目分级（★★ 必背、★ 必会）；源文件里去掉，H() 在标题右侧印灰色星号 */
const STAR = new Map();
rawSrc = rawSrc.replace(/^(#{1,4}\s+.*?)\s*\{(★{1,2})\}\s*$/gm, (m, a, b) => { STAR.set(a.replace(/^#+\s+/, '').trim(), b); return a; });
const QR_BOOK = process.env.DOC_BOOK === 'qr';   // SD-209 P05：插图按源文件标注「| 两本 / 完整版 / 速查」分工，quickref.py 置 DOC_BOOK=qr
const SEC_TITLE = {};
rawSrc.split('\n').forEach(l => { const m = l.match(/^#{1,4}\s+(\d+\.\d+)[\s\u3000]+(.*)$/); if (m) { KNOWN_BM.add('SEC_' + m[1].replace(/\./g, '_')); SEC_TITLE[m[1]] = m[2].trim(); }
  const q = l.match(/^####\s+(\d+)\.\s/); if (q) KNOWN_BM.add('QRI_' + q[1]); });
/* 2026-10-11 用户「做法一」：节 / 主题开头一行「相关：↗ 编号 标题」，可点击跳转。完整版取 DOC_RELATED（相关节索引.json：{"节": ["节", …]}），速查由 quickref.py 写 %%XREF%% 行 */
const RELATED = (() => { try { return process.env.DOC_RELATED ? JSON.parse(fs.readFileSync(process.env.DOC_RELATED, 'utf8')) : {}; } catch (e) { return {}; } })();
function xrefPara(list) {   // list: [{ id, label }]
  const kids = [new TextRun({ text: '相关：', font: FF, size: 16, color: '808080' })];
  list.forEach((it, k) => {
    if (k) kids.push(new TextRun({ text: '　', font: FF, size: 16 }));
    const r = new TextRun({ text: '↗ ' + it.label, font: FF, size: 16, color: '808080' });
    kids.push(KNOWN_BM.has(it.id) ? new InternalHyperlink({ anchor: it.id, children: [r] }) : r);
  });
  return new ParagraphX({ keepNext: true, spacing: { before: 0, after: 80, line: 240 }, children: kids });
}
if (rawSrc.startsWith('---')) {                 // 跳过 YAML front matter
  const end = rawSrc.indexOf('\n---', 3);
  if (end > 0) rawSrc = rawSrc.slice(rawSrc.indexOf('\n', end + 1) + 1);
}
/* 正文段落里以 <br> 结尾的连续行合并成同一段（段内软回车），不再每行另起一段、多出空行（2026-09-29 全书排版复查） */
const src = (() => {
  const L0 = rawSrc.split(/\r?\n/), out = [];
  let inT = false, inC = false;
  const special = t => /^(#{1,6}\s|<table|\||```|%%|---|解释：|(?:<strong>)?警告：|注：|出处：|公司差异：|来源：|详见\s|<tr|<\/table)/.test(t);
  for (let k = 0; k < L0.length; k++) {
    let t = L0[k];
    if (/^```/.test(t)) inC = !inC;
    if (!inC && /^\s*<table/.test(t)) inT = true;
    if (inT || inC) { out.push(t); if (/<\/table>/.test(t)) inT = false; continue; }
    while (/<br\s*\/?>\s*$/.test(t) && k + 1 < L0.length) {
      const nx = L0[k + 1];
      if (!nx.trim() || special(nx.trim())) { t = t.replace(/(<br\s*\/?>\s*)+$/, ''); break; }
      t = t.replace(/\s+$/, '') + nx.trim(); k++;
    }
    t = t.replace(/(<br\s*\/?>\s*)+$/, '');
    out.push(t);
  }
  return out;
})();
/* 另起一页的条目若紧跟在节 / 块标题（及其下的短说明）之后，把分页提到那个标题前，免得标题孤零零留在上一页底部 */
const ITEM_SKIP = new Set(), HEAD_BREAK = new Set();
if (BREAK_IDX.size) {
  const isHead = s => /^#{2,6}\s+/.test(s), isItem = s => /^#{2,6}\s+(\d+\. |[A-Z]-\d+\u3000)/.test(s);
  let k = 0;
  for (let L = 0; L < src.length; L++) {
    if (!isItem(src[L])) continue;
    k += 1; if (!BREAK_IDX.has(k)) continue;
    let target = -1, j = L - 1, paraOk = true;
    while (j >= 0) {
      const s = src[j];
      if (!s.trim()) { j--; continue; }
      if (isHead(s) && !isItem(s) && !/^#{2,6}\s+块索引/.test(s)) { target = j; paraOk = false; j--; continue; }
      if (paraOk && !/^\s*(<table|<tr|<\/table|\||%%)/.test(s) && s.length < 400) { j--; continue; }
      break;
    }
    if (target >= 0) { ITEM_SKIP.add(k); HEAD_BREAK.add(target); }
  }
}
const FIT_ALL = process.env.FIT_ALL !== '0';   // SD-27：全书表格按内容定宽
let COMPACT = false;          // 第零章速查区：表格按内容收宽、逐格判定对齐（SD-23）
/* 预排：先量出每张表按内容算的宽度，供同一条目内多表统一宽度 */
{
  PROBE = true;
  const widths = [], items = []; let item = 0, inCode = false;
  for (let L = 0; L < src.length; L++) {
    const s0 = src[L];
    if (/^```/.test(s0)) { inCode = !inCode; continue; }
    if (inCode) continue;
    if (/^%%COMPACT%%\s*$/.test(s0)) { COMPACT = true; continue; }
    if (/^%%ENDCOMPACT%%\s*$/.test(s0)) { COMPACT = false; continue; }
    if (/^#{1,6}\s+/.test(s0)) { item++; continue; }
    if (/^\s*<table/.test(s0)) {
      const buf = [];
      while (L < src.length && !/<\/table>/.test(src[L])) buf.push(src[L++]);
      buf.push(src[L]);
      const res = htmlTable(buf.join('\n'));
      const pw = res.find(x => x && x.probeW);
      widths.push(pw ? pw.probeW : 0); items.push(item);
    }
  }
  PROBE = false; COMPACT = false;
  const mx = {}, cnt = {};
  widths.forEach((w, k) => { if (w) { mx[items[k]] = Math.max(mx[items[k]] || 0, w); cnt[items[k]] = (cnt[items[k]] || 0) + 1; } });
  widths.forEach((w, k) => { TBL_TARGET[k] = (cnt[items[k]] > 1 && w && mx[items[k]] > w) ? mx[items[k]] : 0; });
}

/* ---------- 全书大纲（2026-09-29 封面 / 目录 / 章首页改版）：章、节、速查主题块 ---------- */
const OUTLINE = [];
{
  let comp = false, inCode = false, q = 0, cur = null;
  for (const s of src) {
    if (/^```/.test(s)) { inCode = !inCode; continue; }
    if (inCode) continue;
    if (/^%%COMPACT%%\s*$/.test(s)) { comp = true; continue; }
    if (/^%%ENDCOMPACT%%\s*$/.test(s)) { comp = false; continue; }
    let m;
    if ((m = s.match(/^##\s+(.*)$/))) { cur = { id: 'CHAP_' + OUTLINE.length, text: m[1].trim(), desc: '', secs: [] }; OUTLINE.push(cur); continue; }
    if (cur && (m = s.match(/^%%CHAPDESC%%\s*(.*)$/))) { cur.desc = unesc(m[1].trim()); continue; }
    /* SD-117 速查区章标记：目录里显示为章标题行（灰底、可点击，跳到该章第一组），正文不显示 */
    if (cur && (m = s.match(/^%%PART%%\s*(.*)$/))) { cur.secs.push({ part: true, id: null, text: unesc(m[1].trim()) }); continue; }
    if (cur && (m = s.match(/^###\s+(.*)$/))) {
      const t = m[1].trim(), id = comp ? 'QRB_' + (q++) : bmk(t);   // 速查区主题块一律用 QRB_n（SD-117 组名以节号开头，不能当正文节）
      if (id) cur.secs.push({ id, text: unesc(t) });
    }
  }
}
OUTLINE.forEach(ch => { ch.secs.forEach((s, k) => { if (s.part) { const nx = ch.secs.slice(k + 1).find(x => !x.part); s.id = nx ? nx.id : ch.id; } }); });
const realSecs = (ch) => ch.secs.filter(s => !s.part);
/* 只有按「第X章」分章的笔记（全书 / 单章分册）才排章首页、总览封面和自生成目录；整理规范等其他文档仍用旧版式 */
const BOOK = OUTLINE.length > 0 && OUTLINE.every(ch => /^(第.{1,3}章|附录)[\s\u3000]/.test(unesc(ch.text)));   // SD-234：附录作末章（「附录　机型差异」）
const NB = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
const splitChap = (t) => { const m = unesc(String(t)).match(/^(第.{1,3}章|附录)[\s　]+(.*)$/); return m ? [m[1], m[2]] : ['', unesc(String(t))]; };
const splitSec = (t) => { const m = String(t).match(/^(\d+(?:\.\d+)*)[\s　]+(.*)$/); return m ? [m[1], m[2]] : ['', String(t)]; };
const chapNo = (cn) => { const k = '零一二三四五六七八九'.indexOf(String(cn).charAt(1)); return k >= 0 ? String(k).padStart(2, '0') : ''; };
/* 目录 / 章首页的一行：整行（编号 + 标题 + 点线 + 页码）都在一个内部超链接里，点哪儿都能跳；页码用 PAGEREF，Word 中 F9 刷新 */
function tocLine(e, w, o = {}) {
  const NUMW = o.numW || 640;
  if (e.chap) return new ParagraphX({
    keepNext: !o.noKeep,   // 按主题查：分栏行要能跨页拆开，单元格内不设 keepNext（LibreOffice 会因此整行推到下一页）
    tabStops: [{ type: TabStopType.RIGHT, position: w - 60 }],
    shading: { type: ShadingType.CLEAR, color: 'auto', fill: 'E6E6E6' },   // SD-97：去掉左侧粗竖条，只留浅灰底
    indent: { left: 80 },
    spacing: o.small ? { before: o.first ? 0 : 50, after: 0, line: 215 } : o.tight ? { before: o.first ? 0 : 120, after: 30, line: 260 } : { before: o.first ? 0 : 200, after: 60, line: 280 },
    children: [
      new InternalHyperlink({ anchor: e.id, children: [
        new TextRun({ text: e.cn + (e.cn ? '　' : '') + e.ct, font: FF, size: o.small ? 19 : 22, bold: true, color: '000000' }),
        new TextRun({ text: '\t', size: o.small ? 19 : 22 }), new PageReference(e.id) ] })
    ]
  });
  /* 说明行：带 id 时整行做成内部超链接（例：总目录里第零章下的「速查主题」跳到本章首页的主题清单） */
  /* 2026-09-30 用户：总目录第零章下的「速查主题」要让人一眼看出能点击跳转——
     → 箭头 + 下划线蓝字 + 「点击跳转」提示 + 点线连页码 */
  if (e.note && e.jump) return new ParagraphX({
    keepLines: true, indent: { left: NUMW }, spacing: { before: 40, after: 40, line: 260 },
    tabStops: [{ type: TabStopType.RIGHT, position: w, leader: LeaderType.DOT }],
    children: [new InternalHyperlink({ anchor: e.id, children: [
      new TextRun({ text: '→ ', font: FF, size: 20, bold: true, color: H2_C }),
      new TextRun({ text: e.note, font: FF, size: 20, bold: true, color: H2_C, underline: {} }),
      new TextRun({ text: '　点击跳转', font: FF, size: 16, color: GRAY }),
      new TextRun({ text: '\t', size: 20 }), new PageReference(e.id) ] })]
  });
  if (e.note) {
    const nr = new TextRun({ text: e.note, font: FF, size: 18, color: e.id ? H2_C : GRAY });
    return new ParagraphX({
      indent: { left: NUMW }, spacing: { before: 20, after: 20, line: 240 },
      children: [e.id ? new InternalHyperlink({ anchor: e.id, children: [nr] }) : nr]
    });
  }
  return new ParagraphX({
    keepLines: true,
    tabStops: [...(e.num ? [{ type: TabStopType.LEFT, position: NUMW }] : []),
               { type: TabStopType.RIGHT, position: w, leader: LeaderType.DOT }],
    indent: e.num ? { left: NUMW, hanging: NUMW } : undefined,
    spacing: o.small ? { before: 0, after: 0, line: 200 } : o.loose ? { before: 60, after: 60, line: 300 } : o.tight ? { before: 8, after: 8, line: 230 } : { before: 20, after: 20, line: 240 },
    children: [
      new InternalHyperlink({ anchor: e.id, children: [
        ...(e.num ? [new TextRun({ text: e.num + '\t', font: FF, size: o.small ? 17 : 20, color: '000000' })] : []),
        new TextRun({ text: e.text, font: FF, size: o.small ? 17 : 20, color: '000000' }),
        new TextRun({ text: '\t', size: o.small ? 17 : 20 }), new PageReference(e.id) ] })
    ]
  });
}
/* 无框多栏排版表：cols = [[Paragraph…], …]，栏宽 colW，栏距 gap，整表居中 */
function colsTable(cols, colW, gap) {
  const B = { top: NB, bottom: NB, left: NB, right: NB };
  const cell = (ch, w) => new TableCell({ width: { size: w, type: WidthType.DXA }, borders: B,
    margins: { top: 0, bottom: 0, left: 0, right: 0 }, children: ch.length ? ch : [new ParagraphX({ children: [] })] });
  const widths = [], cells = [];
  cols.forEach((ch, k) => {
    if (k) { widths.push(gap); cells.push(cell([], gap)); }
    widths.push(colW); cells.push(cell(ch, colW));
  });
  return new Table({ rows: [new TableRow({ children: cells })], alignment: AlignmentType.CENTER, borders: TableBorders.NONE,
    layout: TableLayoutType.FIXED, width: { size: widths.reduce((a, b) => a + b, 0), type: WidthType.DXA }, columnWidths: widths });
}
/* 单册目录页（DOC_SINGLE=1）：不出章序号与章名，整页就是一张目录——
   「目录」标题 + 双线 → 简介一行 → 主题两栏、点线连页码。 */
/* 2026-10-09 用户：「点击右下角页码可以跳转到目录页面」——目录标题处放 TOC_MAIN 书签（全书只放一次），页脚「第 X 页」链到它 */
let TOC_MARKED = false;
const tocMark = () => { if (TOC_MARKED) return []; TOC_MARKED = true; return [new Bookmark({ id: 'TOC_MAIN', children: [new TextRun({ text: '' })] })]; };
let QR_CHID = '';
function singleToc(ch, brk) {
  /* 2026-10-11 用户：「速查笔记去掉第一页的总目录，把按主题查改为主题目录」——速查版不出总目录页，开章直接接主题目录（总目录的书签挪到主题目录标题上） */
  if (SINGLE && process.env.DOC_QRDIMS) { QR_CHID = ch.id; return qrTopicPage(); }
  const n = ch.secs.length;
  const out = [new ParagraphX({ pageBreakBefore: true, spacing: { before: PORTRAIT ? 600 : 200, after: 0 }, children: [] })];
  out.push(new ParagraphX({
    heading: HeadingLevel.HEADING_1, alignment: AlignmentType.CENTER, keepNext: true,
    spacing: { before: 0, after: 120 },
    children: [...tocMark(), new Bookmark({ id: ch.id, children: [new TextRun({ text: process.env.DOC_SINGLE_TOC_TITLE || '按章节查', font: FF_HEAD, size: 40, bold: true, characterSpacing: 60, color: H1_C, style: 'HdrChap' })] }), SECMARK()]
  }));
  const hr = (sz, col, after) => new ParagraphX({ alignment: AlignmentType.CENTER, spacing: { before: 0, after, line: 20 },
    children: [new TextRun({ text: '', size: 2 })],
    border: { bottom: { style: BorderStyle.SINGLE, size: sz, color: col, space: 2 } } });
  out.push(hr(12, H1_LINE, 0));   // SD-97：单线
  /* 2026-09-29 用户：目录页不出简介行；主题单栏竖排 */
  out.push(new ParagraphX({ spacing: { before: 0, after: PORTRAIT ? 400 : 240 }, children: [] }));
  if (n) {
    /* SD-71 只出横版：横版一页高度排不下单栏 32 条，改为两栏（竖版仍单栏） */
    const nc = PORTRAIT ? 1 : 2, GAP = 900;
    const colW = nc === 1 ? Math.min(TOTAL, 7600) : Math.floor((TOTAL - GAP) / 2);
    const per = Math.ceil(n / nc), cols = [];
    /* 主题本身没有编号，这里按顺序补 01…N，便于口头指引「看第 12 条」 */
    let kk = 0;
    const lines = ch.secs.map((sec) => {
      if (sec.part) return { chap: true, id: sec.id, cn: '', ct: sec.text };
      const [sn, t] = splitSec(sec.text);
      /* SD-117：组名带节号时显示节号（与全书第零章首页、正文节号一致）；没有节号的（飞机概况、附录）不编号 */
      ++kk; return { id: sec.id, num: sn || '', text: t };
    });
    /* 2026-10-02：每栏超过 16 行（速查主题 33 组）时不用宽松行距，避免目录挤出第二页 */
    /* 2026-10-07 速查目录分段（%%PART%%：系统 + 飞行流程各段）：行数多时排三栏，只在分段处换栏，取最高一栏最矮的分法 */
    const pk = lines.map((l, k) => l.chap ? k : -1).filter(k => k > 0);
    if (!PORTRAIT && pk.length >= 2 && lines.length > 32) {
      let best = null;
      /* 2026-10-10：速查分 10 段后「第一栏只放系统段」使中栏 24 行，目录标题被挤成孤页（B4）——改为在所有分段处找最高一栏最矮的分法；
         同高时仍优先第一栏只放系统段、再取后者 */
      for (let a = 0; a < pk.length; a++) for (let b = a + 1; b < pk.length; b++) {
        const h = Math.max(pk[a], pk[b] - pk[a], lines.length - pk[b]);
        if (!best || h < best.h || (h === best.h && (a === 0 || best.ai !== 0))) best = { h, a: pk[a], b: pk[b], ai: a };
      }
      const W3 = Math.floor((TOTAL - GAP * 2) / 3), G3 = [lines.slice(0, best.a), lines.slice(best.a, best.b), lines.slice(best.b)];
      out.push(colsTable(G3.map(g => g.map((l, k) => tocLine(l, W3, { numW: 560, tight: true, first: k === 0 }))), W3, GAP));
      return out.concat(qrTopicPage());
    }
    for (let c = 0; c < nc; c++) cols.push(lines.slice(c * per, (c + 1) * per).map((l, k) => tocLine(l, colW, { numW: 560, loose: per <= 16, tight: per > 16, first: k === 0 })));
    out.push(colsTable(cols, colW, GAP));
  }
  return out.concat(qrTopicPage());   // SD-118 单册：目录之后「按主题查」
}
/* SD-118 按主题查：速查条目按主题表（DOC_QRTOPICS，JSON，按标题前缀匹配）列出，点击跳到条目；编号随条目自动更新 */
var CUR_SEC = '';
var _DUPSIGS = null;   // 2026-11-10：源文件里出现不止一次的表签名（见表格函数里 tblSig 的说明）
function dupSigs() {
  if (_DUPSIGS) return _DUPSIGS;
  const cnt = new Map();
  for (const m of String(rawSrc).matchAll(/<table\b[\s\S]*?<\/table>/g)) {
    const k = unesc(m[0].replace(/<[^>]+>/g, '')).replace(/[^\p{L}\p{N}]/gu, '').slice(0, 80);
    if (k) cnt.set(k, (cnt.get(k) || 0) + 1);
  }
  _DUPSIGS = new Set([...cnt].filter(([, v]) => v > 1).map(([k]) => k));
  return _DUPSIGS;
}
/* SD-139：块书签名。块号「A-1」→ BLK_1_14_A1；第 4、5 章「3.」→ BLK_4_17_N3 */
function blkId(sec, title) {
  const s = String(sec).replace('.', '_');
  let m = String(title).match(/^([A-H])-(\d+)[\s\u3000]/); if (m) return 'BLK_' + s + '_' + m[1] + m[2];
  m = String(title).match(/^(\d+)\.\s/); if (m) return 'BLK_' + s + '_N' + m[1];
  return null;
}
/* SD-139 目录后「按主题查」（2026-10-05 用户：删除第零章，保留并扩充按主题查，点击跳到相应章节的知识点）。
   主题表 DOC_TOPICS（JSON）：[{dim, themes:[{theme, items:["1.2 A-2", "4.17 3", "x.y 块号|简称"]}]}]，找不到的块报错。 */
let TOPICS_DONE = false, DIM_I = 0;
/* SD-149（2026-10-06 用户）：全书的「按主题查」五种查法移到第五章之后，作为速查入口（单独一节，从右页开始） */
const TOPICS_AT_END = !SINGLE && !process.env.DOC_TOPICS_FRONT;
/* 2026-10-23（SD-233 两本整合第四步）：完整版的「速查目录」——DOC_TOPICS 指向 qr_directory.py 生成的数据（速查 8 段主题、条目指向完整版），
   DOC_TOPICS_FRONT=1 排在总目录之后，标题由 DOC_TOPICS_TITLE 给；条目可带 ↗（x）、小项、要点（DOC_TOPICS_KEY=1 时在小项下再出一行灰色要点） */
const TOPICS_TITLE = process.env.DOC_TOPICS_TITLE || '主题目录';
const TOPICS_KEY = !!process.env.DOC_TOPICS_KEY;
function bodyTopicPage() {
  if (TOPICS_DONE) return [];
  /* 速查模式（SD-146，DOC_SINGLE=1 且 DOC_QRDIMS）：同一套五维网格，条目写「编号|标题」，跳到速查条目书签 QRI_编号 */
  const qrMode = SINGLE && !!process.env.DOC_QRDIMS;
  const fp = qrMode ? process.env.DOC_QRDIMS : process.env.DOC_TOPICS;
  if (!fp || !fs.existsSync(fp)) return [];
  let dims;
  try { dims = JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { console.error('按主题查索引读取失败：' + e.message); return []; }
  const blocks = {}; let sec = '', comp = false;
  for (const s0 of src) {
    if (/^%%COMPACT%%\s*$/.test(s0)) { comp = true; continue; }
    if (/^%%ENDCOMPACT%%\s*$/.test(s0)) { comp = false; continue; }
    let m = s0.match(/^###\s+(\d+\.\d+)[\s\u3000]/); if (m) { sec = m[1]; continue; }
    if (/^###\s+/.test(s0)) { sec = ''; continue; }
    m = !comp && sec && s0.match(/^####\s+(.+)$/);
    if (m) { const t = unesc(m[1].trim()); const id = blkId(sec, t); if (!id) continue;
      const k = t.match(/^([A-H]-\d+)[\s\u3000]/) ? t.match(/^([A-H]-\d+)/)[1] : t.match(/^(\d+)\./)[1];
      blocks[sec + ' ' + k] = { id, t: t.replace(/^([A-H]-\d+|\d+\.)[\s\u3000]+/, '') }; }
  }
  const clean = (t) => String(t).replace(/（单位：[^）]*）/g, '').replace(/【[^】]*】/g, '').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&').replace(/\s{2,}/g, ' ').trim();   // 2026-10-17：目录里「（&gt; 4000fpm）」原样印出实体
  /* 2026-10-05 用户：「按主题查这些知识点怎么样排列……能不能做到更加整齐，一目了然」——
     每个维度一张网格表：一行 3 个主题，同一行的主题标题对齐；一个主题一格、整格不跨页（cantSplit）；
     条目「编号 + 标题 …… 页码」，编号栏等宽对齐，标题折行时悬挂在编号之后。书签里排在「目录」之后（outlineLevel 0）。 */
  const out = [new ParagraphX({ pageBreakBefore: !(TOPICS_AT_END && DUPLEX && !qrMode), alignment: AlignmentType.CENTER, keepNext: true, spacing: { before: 0, after: 120 }, outlineLevel: 0,   // SD-149：单独一节时由分节换页，不再段前分页
    children: [...(qrMode ? tocMark() : []), ...(qrMode && QR_CHID ? [new Bookmark({ id: QR_CHID, children: [new TextRun({ text: '' })] })] : []),
      new Bookmark({ id: 'TOPICS', children: [new TextRun({ text: TOPICS_TITLE, font: FF_HEAD, size: 40, bold: true, characterSpacing: 60, color: H1_C, style: 'HdrChap' })] }), SECMARK()] })];   // 2026-10-11 用户：「按主题查」改名「主题目录」
  out.push(new ParagraphX({ alignment: AlignmentType.CENTER, keepNext: true, spacing: { before: 0, after: 0, line: 20 }, children: [new TextRun({ text: '', size: 2 })],
    border: { bottom: { style: BorderStyle.SINGLE, size: 12, color: H1_LINE, space: 2 } } }));
  const NAV_AT = out.length, NAV = [];   // 2026-10-11 用户（方案 A）：段导航行（标题线下、图例上），循环后插回这里
  out.push(new ParagraphX({ alignment: AlignmentType.RIGHT, spacing: { before: 40, after: 0 }, children: [   // 2026-10-07：交叉条目图例；2026-10-16：加点击提示（两本）
    new TextRun({ text: '点击段名、主题或条目可跳转', font: FF, size: 16, color: '808080' }),   // SD-209 L06：学习路线放全书按主题查页（前言已满一页）
    ...((qrMode || process.env.DOC_TOPICS_TITLE) ? [new TextRun({ text: '　·　', font: FF, size: 16, color: 'A6A6A6' }), new TextRun({ text: '↗ 灰字', font: FF, size: 16, color: '808080' }), new TextRun({ text: '：其他主题的条目，在此也可查', font: FF, size: 16, color: '808080' })] : [])] }));
  let bad = 0, firstDim = true;
  const NC = PORTRAIT ? 2 : 3, GAP = 300, colW = Math.floor((TOTAL - GAP * (NC - 1)) / NC), NUMW = qrMode ? 540 : 820;
  const NB = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
  const themeCell = (tp, w, paraOnly) => {
    if (!tp) return new TableCell({ width: { size: w, type: WidthType.DXA }, borders: { top: NB, bottom: NB, left: NB, right: NB }, children: [new ParagraphX({ children: [] })] });
    /* 2026-10-07 速查：只有一个主题的段不出主题小标题（nohead）；交叉挂靠的条目编号后加「↗」、标题灰字 */
    const ch = tp.nohead ? [] : [new ParagraphX({ keepLines: true, keepNext: !!paraOnly, spacing: { before: paraOnly ? 100 : 0, after: 40, line: 240 }, indent: { left: 80 },
      shading: { type: ShadingType.CLEAR, color: 'auto', fill: 'E6E6E6' },
      children: [new InternalHyperlink({ anchor: tp.items[0].id, children: [new TextRun({ text: tp.name, font: FF_HEAD, size: 19, bold: true, color: '000000' })] })] })];
    /* 2026-10-12 用户（方案 A：「主题目录按逻辑顺序排列不用留空白排列」）：主题可跨栏接排，栏底不留空白；只保留
       主题标题与第一条同栏、条目与其灰色小项同栏、只有两条的小主题整块；原「一个主题整块不拆栏」作废（样稿里「标题与前两条同栏」仍在栏底留空，放宽） */
    const nIt = tp.items.length;
    tp.items.forEach((it, ii) => { const kn = !!(paraOnly && nIt <= 2 && ii < nIt - 1); ch.push(new ParagraphX({ keepLines: true, keepNext: kn || !!(it.subs && it.subs.length),
      tabStops: [{ type: TabStopType.LEFT, position: NUMW }, { type: TabStopType.RIGHT, position: w, leader: LeaderType.DOT }],
      indent: { left: NUMW, hanging: NUMW }, spacing: { before: 0, after: 0, line: qrMode ? 210 : 200 },   // 2026-10-11 报栏式：速查 220 → 210   // 2026-10-10：全书按主题查条目增多，行距 220 → 200，免得首行整体推页留孤页
      children: [new InternalHyperlink({ anchor: it.id, children: [
        new TextRun({ text: it.num + (it.x ? '↗' : '') + '\t', font: FF, size: qrMode ? 17 : 16, color: it.x ? '808080' : H2_C }),
        new TextRun({ text: it.text, font: FF, size: qrMode ? 17 : 16, color: it.x ? '808080' : '000000' }),
        new TextRun({ text: '\t', size: qrMode ? 17 : 16 }), new PageReference(it.id) ] })] }));
      /* 2026-10-11 用户：按主题查细化到每个知识点——条目下一行灰色小字列出小项（表格首列标签），点击同样跳到该条 */
      if (it.subs && it.subs.length) ch.push(new ParagraphX({ keepLines: true, keepNext: kn, indent: { left: NUMW }, spacing: { before: 0, after: 20, line: 190 },
        children: [new InternalHyperlink({ anchor: it.id, children: [new TextRun({ text: it.subs.join(' · '), font: FF, size: 14, color: '7F7F7F' })] })] }));
      if (TOPICS_KEY && it.key) ch.push(new ParagraphX({ keepLines: true, keepNext: kn, indent: { left: NUMW }, spacing: { before: 0, after: 20, line: 190 },
        children: [new InternalHyperlink({ anchor: it.id, children: [new TextRun({ text: '要点：' + clean(it.key), font: FF, size: 14, italics: false, color: '5B7FA6' })] })] }));
    });
    if (paraOnly) return ch;   // 只要段落（报栏式一栏放多个主题时用）
    return new TableCell({ width: { size: w, type: WidthType.DXA }, borders: { top: NB, bottom: NB, left: NB, right: NB },
      margins: { top: 0, bottom: 120, left: 0, right: 0 }, verticalAlign: VerticalAlign.TOP, children: ch });
  };
  /* 2026-10-22 用户（目录第 13、14 页「不用另起一页，直接接上一页空白区域」）：各段（01～08）不再各自分节——LibreOffice 遇到放得进一页的三栏平衡节会整节推到新页、上一页留白；
     改为整个主题目录一个三栏节，段标题放在栏内（加粗 + 下划线）顺排接续 */
  let flowOpen = false;
  for (const d of dims) {
    const themes = [];
    for (const tp of d.themes) {
      const got = [];
      for (const ent of tp.items) {
        const [key, short, flag, subs, kline] = String(ent).split('|');
        if (qrMode) { got.push({ id: 'QRI_' + key.trim(), num: key.trim(), text: clean(short || ''), x: flag === 'x', subs: (subs || '').split('·').filter(Boolean) }); continue; }
        const b = blocks[key.trim()];
        if (!b) { console.error('按主题查索引：找不到块「' + key + '」（主题：' + tp.theme + '）'); bad++; continue; }
        got.push({ id: b.id, num: key.trim(), text: clean(short || b.t), x: flag === 'x', subs: (subs || '').split('·').filter(Boolean), key: (kline || '').trim() });
      }
      if (got.length) themes.push({ name: clean(tp.theme), items: got, nohead: !!tp.nohead });
    }
    if (!themes.length) continue;
    const dimRun = new TextRun({ text: d.dim, font: FF_HEAD, size: 24, bold: true, color: H2_C });
    NAV.push({ id: 'TOPICS_D' + DIM_I, text: d.dim });
    if (!flowOpen) { out.push({ __cols: NC }); flowOpen = true; }
    out.push(new ParagraphX({ keepNext: true, outlineLevel: qrMode ? undefined : 1, spacing: { before: firstDim ? 120 : 200, after: 80 }, children: [new Bookmark({ id: 'TOPICS_D' + (DIM_I++), children: [dimRun] })],   // SD-149：每种查法一个书签，目录 / PDF 书签直达
      border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: H1_LINE, space: 2 } } }));
    firstDim = false;
    const widths = []; for (let k = 0; k < NC; k++) { if (k) widths.push(GAP); widths.push(colW); }
    /* 2026-10-11 用户：「主题页的排版能不能优化一下，空白太多了」「效率再高一点一目了然」——
       由「一行三个主题、行高取最高者」的网格改为报栏式分栏：每段标题通栏，其下用三栏连续分栏节（Word 分栏，续排时列间自动平衡），
       主题按顺序自上而下排、主题标题与下一行同页（keepNext）；分栏节在组装 SECTIONS 时由哨兵 {__cols} 拆出（expandCols）。 */
    themes.forEach(t => themeCell(t, colW, true).forEach(x => out.push(x)));   // 主题标题 + 条目 keepNext 成块；栏末平衡偶尔拆栏（试过单格表包主题，LibreOffice 不再平衡、页数 5 → 7，弃用）
  }
  if (flowOpen) out.push({ __cols: 1 });
  if (NAV.length > 1) {
    const kids = [];
    const half = NAV.length > 6 ? Math.ceil(NAV.length / 2) : 0;   // 段多时分两行、每行一半，不靠自动折行（LibreOffice 会在「10」后断开）
    NAV.forEach((n, k) => { if (k && k === half) kids.push(new TextRun({ text: '', break: 1 })); else if (k) kids.push(new TextRun({ text: '　·　', font: FF, size: 18, color: 'A6A6A6' }));
      kids.push(new InternalHyperlink({ anchor: n.id, children: [new TextRun({ text: n.text.replace(/ /g, '\u00A0'), font: FF_HEAD, size: 18, bold: true, color: H2_C, underline: { type: UnderlineType.SINGLE, color: H2_C } })] })); });   // 2026-10-16 用户：「01-09 下面加一根横线……让人知道点击就可以跳转」   // 段名内不折行
    out.splice(NAV_AT, 0, new ParagraphX({ keepNext: true, alignment: AlignmentType.CENTER, spacing: { before: 100, after: 40, line: 260 }, children: kids }));
  }
  /* 2026-10-21：原「网格表后补 1pt 段落」已删——10-11 改报栏式分栏后末尾不是表格，这个段落落在分栏节之后，
     目录排满页底时被挤成单独一页、下一节再段前分页，留下空白页（速查 1021R1 第 15 页） */
  TOPICS_DONE = true;
  if (bad) console.error('按主题查索引：共 ' + bad + ' 处引用找不到对应的块');
  return out;
}
function qrTopicPage() {
  if (SINGLE && process.env.DOC_QRDIMS) return bodyTopicPage();   // SD-213（用户 2026-10-20 第 87 条）：删「必背清单」，两本条目标题不再标星级   // SD-146：速查版用五维网格；SD-209 N5：其后接「必背清单（★★）」
  const fp = process.env.DOC_QRTOPICS;
  if (!fp || !fs.existsSync(fp)) return [];
  let topics;
  try { topics = JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { console.error('速查主题索引读取失败：' + e.message); return []; }
  const items = []; let comp = false;
  for (const s of src) {
    if (/^%%COMPACT%%\s*$/.test(s)) { comp = true; continue; }
    if (/^%%ENDCOMPACT%%\s*$/.test(s)) { comp = false; continue; }
    const m = comp && s.match(/^####\s+(\d+)\.\s+(.+)$/);
    if (m) items.push({ n: m[1], t: unesc(m[2].trim()) });
  }
  /* SD-106：目录性质的页面不写单位；按主题查也不写机型标签（用户 2026-10-03） */
  const clean = (t) => String(t).replace(/（单位：[^）]*）/g, '').replace(/【[^】]*】/g, '').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&').replace(/\s{2,}/g, ' ').trim();   // 2026-10-17：目录里「（&gt; 4000fpm）」原样印出实体
  const blocks = [];
  for (const tp of topics) {
    const got = [];
    for (const ent of tp.items) {
      /* 「标题前缀|简称」：按前缀找条目，页面只显示简称（用户 2026-10-03：尽量简洁一目了然）；无简称则显示前缀 */
      const [key, short] = String(ent).split('|');
      const hit = items.filter(x => x.t.startsWith(key));
      if (hit.length > 1) console.error('速查主题索引：前缀「' + key + '」匹配到多条，取第一条');
      if (hit.length) got.push({ n: hit[0].n, t: short || key }); else console.error('速查主题索引：找不到条目「' + key + '」');
    }
    if (got.length) blocks.push([{ chap: true, id: 'QRI_' + got[0].n, cn: '', ct: clean(tp.theme) }].concat(got.map(it => ({ id: 'QRI_' + it.n, num: it.n, text: clean(it.t) }))));
  }
  if (!blocks.length) return [];
  const out = [new ParagraphX({ pageBreakBefore: true, alignment: AlignmentType.CENTER, keepNext: true, spacing: { before: 0, after: 120 },
    children: [new Bookmark({ id: 'QRTOPIC', children: [new TextRun({ text: '主题目录', font: FF_HEAD, size: 32, bold: true, characterSpacing: 60, color: H1_C })] })] })];
  out.push(new ParagraphX({ alignment: AlignmentType.CENTER, spacing: { before: 0, after: 0, line: 20 }, children: [new TextRun({ text: '', size: 2 })],
    border: { bottom: { style: BorderStyle.SINGLE, size: 12, color: H1_LINE, space: 2 } } }));
  out.push(new ParagraphX({ spacing: { before: 0, after: 60, line: 120 }, children: [] }));
  const nc = PORTRAIT ? 2 : 4, GAP = 360;   // 主题增至 13 个，横版 4 栏仍一页（2026-10-03）
  const colW = Math.floor((TOTAL - GAP * (nc - 1)) / nc);
  /* 不拆主题，把主题块按顺序切成 nc 栏，使最长一栏最短（长标题按两行估算） */
  const hgt = (b) => b.reduce((a, l) => a + (l.chap ? 1.4 : (String(l.text).length > 24 ? 2 : 1)), 0);
  const H = blocks.map(hgt), pre = [0]; H.forEach(h => pre.push(pre[pre.length - 1] + h));
  const seg = (i, j) => pre[j] - pre[i];
  let best = null;
  const rec = (start, left, cuts) => {
    if (left === 1) { const c = cuts.concat([blocks.length]); let st = 0, mx = 0; c.forEach(e => { mx = Math.max(mx, seg(st, e)); st = e; }); if (!best || mx < best.mx) best = { mx, c }; return; }
    for (let e = start + 1; e <= blocks.length - left + 1; e++) rec(e, left - 1, cuts.concat([e]));
  };
  rec(0, Math.min(nc, blocks.length), []);
  const cols = []; let st = 0;
  best.c.forEach(e => { cols.push([].concat(...blocks.slice(st, e))); st = e; });
  while (cols.length < nc) cols.push([]);
  out.push(colsTable(cols.map(c => c.map((l, k) => tocLine(l, colW, { numW: 460, small: true, first: k === 0 }))), colW, GAP));
  return out;
}
/* SD-209 N5（2026-10-19）：速查「必背清单（★★）」——标 {★★} 的条目按 8 段列出，点击跳条目；分栏排法同主题目录 */
function starListPage() {
  const items = []; let comp = false, part = '';
  for (const s of src) {
    if (/^%%COMPACT%%\s*$/.test(s)) { comp = true; continue; }
    if (/^%%ENDCOMPACT%%\s*$/.test(s)) { comp = false; continue; }
    const pm = s.match(/^%%PART%%\s*(.+)$/); if (pm) { part = pm[1].trim(); continue; }
    const m = comp && s.match(/^####\s+(\d+)\.\s+(.+)$/);
    if (m) { const t = m[2].trim(); if ((STAR.get(t) || STAR.get(m[1] + '. ' + t)) === '★★') items.push({ n: m[1], t: unesc(t), part }); }
  }
  if (process.env.STAR_LOG) console.error('STARLIST', items.length, STAR.size, [...STAR.keys()].slice(0, 3), src.filter(x => /^####\s+\d+\./.test(x)).slice(0, 2));
  if (!items.length) return [];
  const clean = (t) => String(t).replace(/（单位：[^）]*）/g, '').replace(/【[^】]*】/g, '').replace(/\s{2,}/g, ' ').trim();
  const blocks = []; let cur = null;
  for (const it of items) {
    if (!cur || cur[0].ct !== it.part) { cur = [{ chap: true, id: 'QRI_' + it.n, cn: '', ct: it.part }]; blocks.push(cur); }
    cur.push({ id: 'QRI_' + it.n, num: it.n, text: clean(it.t) });
  }
  const out = [new ParagraphX({ pageBreakBefore: true, alignment: AlignmentType.CENTER, keepNext: true, spacing: { before: 0, after: 120 },
    children: [new Bookmark({ id: 'STARLIST', children: [new TextRun({ text: '必背清单（★★）', font: FF_HEAD, size: 32, bold: true, characterSpacing: 60, color: H1_C })] })] })];
  out.push(new ParagraphX({ alignment: AlignmentType.CENTER, spacing: { before: 0, after: 0, line: 20 }, children: [new TextRun({ text: '', size: 2 })],
    border: { bottom: { style: BorderStyle.SINGLE, size: 12, color: H1_LINE, space: 2 } } }));
  out.push(new ParagraphX({ alignment: AlignmentType.CENTER, spacing: { before: 60, after: 120 }, children: [new TextRun({ text: '★★ ＝ 必背（限制、门槛、记忆项目、两型差异、必背数值表）；★ ＝ 必会（原理与判断逻辑），见各条目标题；点击条目可跳转。', font: FF, size: 17, color: GRAY })] }));
  /* 每段一张小表（段内条目均分 4 栏）：整页一张大表时首页只剩标题、表被整体推到下一页（LibreOffice 对单行超高表的处理），分段表可逐页填满 */
  const nc = PORTRAIT ? 2 : 4, GAP = 360;
  const colW = Math.floor((TOTAL - GAP * (nc - 1)) / nc);
  for (const b of blocks) {
    const head = b[0], its = b.slice(1), per = Math.ceil(its.length / nc), cols = [];
    for (let c = 0; c < nc; c++) cols.push(its.slice(c * per, (c + 1) * per));
    out.push(new ParagraphX({ keepNext: true, spacing: { before: 160, after: 40 }, children: [new InternalHyperlink({ anchor: head.id, children: [new TextRun({ text: head.ct, font: FF_HEAD, size: 21, bold: true, color: H1_C })] })],
      border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: H2_LINE, space: 2 } } }));
    out.push(colsTable(cols.map(c => c.map((l, k) => tocLine(l, colW, { numW: 460, small: true, first: k === 0 }))), colW, GAP));
  }
  return out;
}
/* SD-209 L3：附录「缩写与术语」——abbr_index.py 从两本「注：缩写：英文全称（中文）」收集，DOC_ABBR 指向 build/缩写表.json；两本末尾各一份 */
function abbrPage() {
  const fp = process.env.DOC_ABBR; if (!fp || !fs.existsSync(fp)) return [];
  let rows; try { rows = JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { console.error('缩写表读取失败：' + e.message); return []; }
  if (!rows.length) return [];
  const esc = (x) => String(x || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const html = '<table class="ftn split-ok"><tr class="hdr"><th>缩写</th><th>英文全称</th><th>中文</th></tr>' +
    rows.map(r => '<tr><td>' + esc(r.abbr) + '</td><td class="center">' + esc(r.en) + '</td><td class="center">' + esc(r.zh || '—') + '</td></tr>').join('') + '</table>';
  const out = [new ParagraphX({ pageBreakBefore: true, heading: HeadingLevel.HEADING_1, spacing: { before: 0, after: 160 },
    children: [new Bookmark({ id: 'ABBR', children: [new TextRun({ text: '附录　缩写与术语', font: FF_HEAD, size: 36, bold: true, color: H1_C, style: 'HdrChap' })] }), SECMARK()],
    border: { bottom: { style: BorderStyle.SINGLE, size: 12, color: H1_LINE, space: 6 } } })];
  out.push(new ParagraphX({ spacing: { before: 60, after: 120 }, children: [new TextRun({ text: '按字母序；中文为 FCOM / FCTM 译名。', font: FF, size: 18, color: GRAY })] }));
  return out.concat(htmlTable(html));
}
/* 章首页：大号章序号 → 章名（Heading 1，页眉 STYLEREF 取它）+ 粗线 → 本章简介 → 本章各节与页码 */
function chapterOpener(ch, brk) {
  const [cn] = splitChap(ch.text);
  const no = chapNo(cn), n = ch.secs.length;
  if (SINGLE) return singleToc(ch, brk);
  /* 条目多（> 24 项）的章首页收紧上方留白与列表间距，整页目录上移，避免最后一两行被挤到下一页（2026-09-30 用户，第零章「本章速查主题」） */
  const dense = n > 24;
  const out = [new ParagraphX({ pageBreakBefore: !!brk, spacing: { before: 0, after: PORTRAIT ? 2400 : dense ? 60 : 500 }, children: [] })];
  if (no) out.push(new ParagraphX({ spacing: { before: 0, after: 0 }, keepNext: true,
    children: [new TextRun({ text: no, font: FF_HEAD, size: 150, bold: true, color: C(PAL.chap || 'C9D8E8', '000000') })] }));
  out.push(new ParagraphX({
    heading: HeadingLevel.HEADING_1, keepNext: true,
    children: [new Bookmark({ id: ch.id, children: [new TextRun({ text: unesc(ch.text), font: FF_HEAD, size: 44, bold: true, color: H1_C, style: 'HdrChap' })] }), SECMARK()],
    spacing: { before: 60, after: 160 },
    border: { bottom: { style: BorderStyle.SINGLE, size: 24, color: H1_LINE, space: 8 } }
  }));
  if (ch.desc) out.push(new ParagraphX({ spacing: { before: 60, after: 0, line: 340 },
    children: [new TextRun({ text: ch.desc, font: FF, size: 22, color: '404040' })] }));
  if (n) {
    const quick = ch.secs.every(s => /^QRB_/.test(s.id));
    /* 用户 2026-10-03：第零章「本章速查主题」改名「按章节查」、居中，与下一页「按主题查」同一样式、相互对应 */
    out.push(new ParagraphX({ keepNext: true, alignment: quick ? AlignmentType.CENTER : undefined, spacing: { before: PORTRAIT ? 900 : quick ? 60 : dense ? 200 : 480, after: quick ? 80 : 120 },   // 按章节查标题放大后收紧上下间距，整页不溢出
      border: { bottom: { style: BorderStyle.SINGLE, size: quick ? 12 : 4, color: quick ? H1_LINE : C(INK2, '000000'), space: 4 } },
      children: [new TextRun({ text: quick ? '按章节查' : '本章内容', color: H1_C, font: FF, size: quick ? 32 : 20, bold: true, characterSpacing: quick ? 60 : 40 })] }));
    const nc = n <= 10 ? 1 : (PORTRAIT ? 2 : (n > 20 ? 3 : 2)), GAP = 600;
    const colW = nc === 1 ? Math.min(TOTAL, 9000) : Math.floor((TOTAL - GAP * (nc - 1)) / nc);
    const per = Math.ceil(n / nc), cols = [];
    /* 用户 2026-10-03：全书「本章速查主题」不列章标题行，只列组（单册目录仍分章） */
    const secs0 = ch.secs.filter(s => !s.part), per0 = Math.ceil(secs0.length / nc);
    for (let c = 0; c < nc; c++) cols.push(secs0.slice(c * per0, (c + 1) * per0).map((s) => {
      const [num, t] = splitSec(s.text); return tocLine({ id: s.id, num, text: t }, colW, { numW: 600 });
    }));
    const tb = colsTable(cols, colW, GAP);
    out.push(tb);
    if (quick) out.push(...qrTopicPage());   // SD-118
  }
  return out;
}

const body = [];
const CHAP_IDX = [];   // 双面印刷：每章起点（分节，从奇数页开始）
const modules = [];          // 分册（## 级标题），与 OUTLINE 一一对应
let i = 0, docTitle = '', pendingBreak = false, QRB_N = 0;

while (i < src.length) {
  let ln = src[i];

  /* HTML 注释整行：不渲染（速查区用它保留「详见」给校验脚本，成品里不出现） */
  if (/^\s*<!--[\s\S]*?-->\s*$/.test(ln)) { i++; continue; }

  if (/^```/.test(ln)) {                       // 代码块
    const buf = []; i++;
    while (i < src.length && !/^```/.test(src[i])) buf.push(src[i++]);
    i++; body.push(codeBlock(buf)); body.push(P('', { before: 0, after: 40 })); continue;
  }
  if (/^\s*<table/.test(ln)) {                 // 内嵌 HTML 表格
    const buf = [], tStart = i; let tailHtml = '';
    while (i < src.length && !/<\/table>/.test(src[i])) buf.push(src[i++]);
    buf.push(src[i++]);
    /* 续表不重复表头（用户 2026-10-03）：紧接上一张表（中间只有空行）、表头逐字相同的表，视为同一张表的续表——表头标 ghost，参与列规则判断但不印出 */
    { const hm = buf.join('\n').match(/<tr class="hdr[^"]*">[\s\S]*?<\/tr>/); const hs = hm ? hm[0].replace(/<[^>]+>|\s+/g, '') : '';
      let k = tStart - 1; while (k >= 0 && (!src[k].trim() || /^(注：|出处：|来源：)/.test(src[k].trim()))) k--;   // 中间只隔空行或注 / 出处行，仍算续表（4.8 电气故障处置）
      if (hs && globalThis.__lastTbl && globalThis.__lastTbl.end === k + 1 && globalThis.__lastTbl.hdr === hs) {
        const j0 = buf.findIndex(x => /<tr class="hdr/.test(x)); if (j0 >= 0) buf[j0] = buf[j0].replace('<tr class="hdr', '<tr class="hdr ghost'); }
      globalThis.__lastTbl = { end: i, hdr: hs }; }
    /* 用户 2026-10-04 样本：表后紧跟的「注：」放进表格最后一行（整行合并）——多条：每条一个「•」（条内 <br> 后的段落作「–」子项 / 编号子项）；
       只有一条且不分段：整行居中；不再写「注：」前缀。「出处 / 公司差异」仍在表外。DOC_NOTES_OUTSIDE=1 可恢复旧排法 */
    if (process.env.DOC_NOTES_INROW) {   // SD-130 起默认不进表；DOC_NOTES_INROW=1 恢复「说明进表格末行」
      let j = i; const notes = [];
      while (j < src.length) { const t = src[j].trim();
        if (!t) { j++; continue; }
        if (/^注：/.test(t)) { notes.push(t.replace(/^注：\s*/, '')); j++; continue; }
        break; }
      if (notes.length) {
        const html0 = buf.join('\n');
        const hr = html0.match(/<tr class="hdr[^"]*">([\s\S]*?)<\/tr>/) || html0.match(/<tr[^>]*>([\s\S]*?)<\/tr>/);
        let nc = 0; if (hr) hr[1].replace(/<t[hd]([^>]*)>/g, (m, at) => { const cs = at.match(/colspan="(\d+)"/); nc += cs ? +cs[1] : 1; return m; });
        if (nc >= 1) {
          let cell;
          if (notes.length === 1 && !/<br\s*\/?>/.test(notes[0])) cell = '<td colspan="' + nc + '" class="center">' + notes[0] + '</td>';
          else cell = '<td colspan="' + nc + '" class="cell-bullet">' + notes.map(n => { const ps = n.split(/<br\s*\/?>/).filter(x => x.replace(/<[^>]+>/g, '').trim());
            return ps.map((p, pi) => pi === 0 ? p : (/^\s*(<[^>]+>\s*)*[①-⑳]/.test(p) ? '- ' + p : '- ' + p)).join('<br>'); }).join('<br>') + '</td>';
          /* 用户 2026-10-04「说明行与表格分页」：说明行做成紧接的单行表（列宽沿用上表），表格与说明行之间允许换页 */
          tailHtml = '<table class="ftn tailtbl">\n<tr class="tailrow">' + cell + '</tr>\n</table>';
          i = j; globalThis.__lastTbl.end = i; } } }
    { let j = i; while (j < src.length && !src[j].trim()) j++;
      KEEP_LAST = j < src.length && /^(注：|出处：|解释：|公司差异：)/.test(src[j].trim()); }   // 表后注 / 出处 / 解释与表格末行同页
    const keepTail = KEEP_LAST; if (tailHtml) KEEP_LAST = false;
    const tbs = htmlTable(buf.join('\n')).filter(Boolean);
    let tts = [];
    if (tailHtml) { KEEP_LAST = keepTail; tts = htmlTable(tailHtml).filter(Boolean); }
    KEEP_LAST = false;
    if (tbs.length) { body.push(...tbs, ...tts); const g = tableGap(src, i); if (g) body.push(g); }
    continue;
  }
  if (/^\s*\|/.test(ln)) {                     // markdown 表格
    const raw = [];
    while (i < src.length && /^\s*\|/.test(src[i])) raw.push(src[i++]);
    const rows = raw
      .filter(r => !/^\s*\|[\s:|-]+\|\s*$/.test(r))
      .map(r => r.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim()));
    body.push(mdTable(rows)); { const g = tableGap(src, i); if (g) body.push(g); } continue;
  }
  if (/^%%KEY%%/.test(ln)) {   // SD-209 Q08：速查条目首行「要点：一句话结论」——加粗标签、左侧深蓝竖条、与下文同页
    body.push(new ParagraphX({ children: runs('<strong>要点：</strong>' + ln.replace(/^%%KEY%%\s*/, ''), { size: 19 }), spacing: { before: 20, after: 60, line: 280 }, keepNext: true,   /* SD-228：要点行间距约减半 */
      border: { left: { style: BorderStyle.SINGLE, size: 18, color: INK, space: 6 } } }));
    i++; continue; }
  if (/^%%SUB%%/.test(ln)) {   // SD-209 批 3 N1 / N3：节内分组小标题（如系统节末的「技术提示」）——不编号、不进目录，与下面的条目同页
    dumpBlk('sub', ln.replace(/^%%SUB%%\s*/, ''));
    body.push(new ParagraphX({ children: [new TextRun({ text: ln.replace(/^%%SUB%%\s*/, ''), font: FF_HEAD, size: 22, bold: true, color: INK })], spacing: { before: 280, after: 100 }, keepNext: true,
      border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: INK, space: 3 } } }));
    i++; continue; }
  if (/^%%FIG(SIDE|RIGHT)?%%/.test(ln)) {   // SD-136 暂缓（用户 2026-10-04）：默认不排图，DOC_FIGS=1 全排；2026-10-09 用户「除了 171 条的图，去掉其余所有插图」→ DOC_FIGS=逗号分隔的文件名片段＝白名单；源文件插图行保留（OneNote 用）
    const fl = process.env.DOC_FIGS || '';
    const bookTok = ln.split('|').slice(3).map(x => x.trim()).find(x => /^(两本|完整版|速查)$/.test(x));   // SD-209 P05：源文件标注分工，优先于 DOC_FIGS 白名单
    const okFig = bookTok ? (bookTok === '两本' || (QR_BOOK ? bookTok === '速查' : bookTok === '完整版')) : (fl === '1' || (fl && fl.split(',').some(k => k.trim() && ln.includes(k.trim()))));
    if (!okFig) { i++; continue; }
  }
  if (/^%%FIG%%/.test(ln)) { const spec9 = ln.replace(/^%%FIG%%\s*/, ''), opt9 = spec9.split('|').slice(3).map(x => x.trim()), keep9 = opt9.includes('同页'), left9 = opt9.includes('左');   // SD-207：「%%FIG%% 文件 | 图注 | 宽度 | 同页」——上图下表，图注与下面的表同页（只限点名；大表跟图强绑会被拆页）
    let j9 = i + 1; while (j9 < src.length && !src[j9].trim()) j9++; const sp9 = spec9.split('|').slice(0, 3); { const fb = require('path').basename(String(sp9[0] || '').trim()); if (FIGW.has(fb) && !process.env.NO_FIGW) sp9[2] = ' ' + FIGW.get(fb); }
    const f0 = figParts(sp9.join('|'), keep9 && j9 < src.length && /^<table/.test(src[j9].trim()), left9); body.push(f0.img); if (f0.capP) body.push(f0.capP); i++; continue; }
  if (/^%%FIG(SIDE|RIGHT)%%/.test(ln)) {       // 左图右表；FIGRIGHT：左表右图
    const RIGHT = /^%%FIGRIGHT%%/.test(ln);
    const f0 = figParts(ln.replace(/^%%FIG(SIDE|RIGHT)%%\s*/, '')); i++;
    while (i < src.length && !src[i].trim()) i++;
    const buf = []; while (i < src.length && !/<\/table>/.test(src[i])) buf.push(src[i++]); buf.push(src[i++]);
    const lw0 = f0.wtw + 240, TOT0 = TOTAL; TOTAL = TOT0 - lw0 - 300;   // 右栏里的表按右栏宽度排
    let tbs; SIDE_FILL = true; SIDE_SLACK = 0; try { tbs = htmlTable(buf.join('\n')).filter(Boolean); } finally { TOTAL = TOT0; SIDE_FILL = false; }
    const slack0 = tbs.length === 1 ? SIDE_SLACK : 0;
    const none = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
    const nb = { top: none, bottom: none, left: none, right: none };
    const lw = f0.wtw + 240, rw = TOTAL - lw - slack0;   // 2026-10-22：表按内容定宽，余下的宽度留在整组外侧（图紧挨表）
    const sideBrk = !PROBE && tbs.some(t => BRK_TABLES.has(t));   // 1021：fit_fix 判定并排表要下移 / 拆开时，作用到外层图表组（内层表不在正文流里，原先分页记录落空）
    if (body.length && body[body.length - 1] instanceof Table) body.push(new ParagraphX({ spacing: { before: 0, after: 60 }, children: [] }));   // 1020R1（用户截图 8：图与表的位置乱七八糟）：紧接上一张表时先隔一段，否则 LibreOffice 把两张表并成一张、外层表沿用上一张的宽度，图被表压住
    const sideTbl = new Table({ width: { size: lw + rw, type: WidthType.DXA }, columnWidths: RIGHT ? [rw, lw] : [lw, rw], layout: TableLayoutType.FIXED,
      borders: { top: none, bottom: none, left: none, right: none, insideHorizontal: none, insideVertical: none },
      rows: [new TableRow({ cantSplit: false, children: (() => {   // 2026-10-22：外层不设「行不拆」——LibreOffice 对含内嵌表的不拆行放得下也挪到下一页（完整版 1.14 刹车图表组留大半页空）；真拆开由 fit_fix 整组移页
        const figC = new TableCell({ width: { size: lw, type: WidthType.DXA }, borders: nb, verticalAlign: VerticalAlign.TOP, children: [f0.img, ...(f0.capP ? [f0.capP] : [])] });
        const tblC = new TableCell({ width: { size: rw, type: WidthType.DXA }, borders: nb, verticalAlign: VerticalAlign.TOP,   /* 第 109 条：图、表顶端对齐（原垂直居中，图高于表时表上方留大块空白） */ margins: RIGHT ? { right: 200 } : { left: 200 }, children: [...tbs, new ParagraphX('')] });
        return RIGHT ? [tblC, figC] : [figC, tblC]; })() })] });
    body.push(sideTbl); if (sideBrk) BRK_TABLES.add(sideTbl);
    body.push(new ParagraphX({ spacing: { before: 0, after: 60 }, children: [] }));   // 1020R1：并排表后紧跟下一张表时 LibreOffice 把两张并成一张，外层表按下一张表的列宽排窄、图被压住（1.14-1 刹车压力图）——后面也隔一段
    continue;
  }
  if (/^%%TABPAIR%%/.test(ln)) {   // 2026-10-23 用户（速查第 160 条）：「这两个表格能否并列排版，下面放注释」——%%TABPAIR%% [左栏百分比]，紧跟两张表左右并排
    const ratio = (+((ln.match(/(\d+)/) || [])[1] || 50)) / 100; i++;
    const grab = () => { while (i < src.length && !src[i].trim()) i++; const b = []; while (i < src.length && !/<\/table>/.test(src[i])) b.push(src[i++]); b.push(src[i++]); return b.join('\n'); };
    const h1 = grab(), h2 = grab();
    const TOT0 = TOTAL, gap = 300, lw = Math.round((TOT0 - gap) * ratio), rw = TOT0 - gap - lw;
    let t1, t2, w1 = lw, w2 = rw; SIDE_FILL = true; PAIR_MODE = true;   // 两表都按内容定宽（SD-144），左表剩的宽度让给右表；两表紧挨，多出的空位留在整组右侧（同 FIGSIDE）
    try { TOTAL = lw; SIDE_SLACK = 0; t1 = htmlTable(h1).filter(Boolean); w1 = lw - SIDE_SLACK;
          TOTAL = rw + (lw - w1); SIDE_SLACK = 0; t2 = htmlTable(h2).filter(Boolean); w2 = TOTAL - SIDE_SLACK; } finally { TOTAL = TOT0; SIDE_FILL = false; SIDE_SLACK = 0; PAIR_MODE = false; }
    const none = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
    const nb = { top: none, bottom: none, left: none, right: none };
    const pairBrk = !PROBE && [...t1, ...t2].some(t => BRK_TABLES.has(t));
    if (body.length && body[body.length - 1] instanceof Table) body.push(new ParagraphX({ spacing: { before: 0, after: 60 }, children: [] }));
    const pairTbl = new Table({ width: { size: w1 + gap + w2, type: WidthType.DXA }, columnWidths: [w1 + gap, w2], layout: TableLayoutType.FIXED,
      borders: { top: none, bottom: none, left: none, right: none, insideHorizontal: none, insideVertical: none },
      rows: [new TableRow({ cantSplit: true, children: [   // 两表并排整组不拆页（SD-230）

        new TableCell({ width: { size: w1 + gap, type: WidthType.DXA }, borders: nb, verticalAlign: VerticalAlign.TOP, margins: { right: gap }, children: [...t1, new ParagraphX('')] }),
        new TableCell({ width: { size: w2, type: WidthType.DXA }, borders: nb, verticalAlign: VerticalAlign.TOP, children: [...t2, new ParagraphX('')] })] })] });
    body.push(pairTbl); if (pairBrk) BRK_TABLES.add(pairTbl);
    body.push(new ParagraphX({ spacing: { before: 0, after: 60 }, children: [] }));
    continue;
  }
  if (/^%%PAGEBREAK%%\s*$/.test(ln)) { pendingBreak = true; i++; continue; }
  if (/^%%CHAPDESC%%/.test(ln)) { i++; continue; }   // 章简介：已排在章首页
  if (/^%%PART%%/.test(ln)) { i++; continue; }      // SD-117 速查区章标记：只用于目录
  if (/^%%COMPACT%%\s*$/.test(ln)) { COMPACT = true; i++; continue; }
  if (/^%%ENDCOMPACT%%\s*$/.test(ln)) { COMPACT = false; i++; continue; }
  if (/^%%NAV%%\s*$/.test(ln)) {
    i++; const rows = [];
    while (i < src.length && !/^%%ENDNAV%%\s*$/.test(src[i])) {
      const t = src[i++].trim();
      if (t) { const p = t.split('|'); rows.push({ id: p[0].trim(), title: p.slice(1).join('|').trim() }); }
    }
    i++; body.push(navTable(rows)); continue;
  }
  if (/^#\s+/.test(ln)) { docTitle = ln.replace(/^#\s+/, ''); i++; continue; }
  if (/^##\s+/.test(ln)) {
    BLK_OPEN = false;   // DOC_DUMP_CELLS 表外块：章标题后不再属于上一条目
    const t = ln.replace(/^##\s+/, '');
    const cid = 'CHAP_' + modules.length;
    modules.push({ id: cid, text: t });
    const ch = OUTLINE[modules.length - 1];
    if (DUPLEX) CHAP_IDX.push(body.length);
    if (BOOK) {
      body.push(...chapterOpener(ch, !DUPLEX && (pendingBreak || HEAD_BREAK.has(i))));
      AFTER_H1 = true; pendingBreak = true;        // 章首页单独一页，正文从下一页开始
    } else { body.push(H(t, 1, !DUPLEX && (pendingBreak || HEAD_BREAK.has(i)), cid)); pendingBreak = false; }
    i++; continue;
  }
  if (/^#####\s+/.test(ln)) { body.push(H(ln.replace(/^#####\s+/, ''), 4, pendingBreak || HEAD_BREAK.has(i))); pendingBreak = false; i++; continue; }
  if (/^####\s+/.test(ln)) { const t4 = ln.replace(/^####\s+/, ''), qn = COMPACT && t4.match(/^(\d+)\.\s/);   // SD-118：速查条目加书签 QRI_n，供「按主题查」跳转
    const bid = !COMPACT && CUR_SEC ? blkId(CUR_SEC, t4) : null;                                          // SD-139：正文块加书签 BLK_节_块，供目录后的「按主题查」跳转
    CUR_BLK = bid;   // DOC_DUMP_CELLS：表格归属的条目
    BLK_OPEN = !!bid;   // DOC_DUMP_CELLS 表外块：进入条目
    body.push(H(t4, 3, pendingBreak || HEAD_BREAK.has(i), qn ? 'QRI_' + qn[1] : (bid || undefined))); pendingBreak = false; i++; continue; }
  if (/^###\s+/.test(ln)) {
    BLK_OPEN = false;   // DOC_DUMP_CELLS 表外块：节标题后不再属于上一条目
    const t3 = ln.replace(/^###\s+/, '').trim();
    { const sm = t3.match(/^(\d+\.\d+)[\s\u3000]/); CUR_SEC = sm ? sm[1] : ''; }
    body.push(H(t3, 2, pendingBreak || HEAD_BREAK.has(i), COMPACT ? 'QRB_' + (QRB_N++) : undefined));
    if (!COMPACT && CUR_SEC && (RELATED[CUR_SEC] || []).length)   // 做法一：完整版节首「相关」行
      body.push(xrefPara(RELATED[CUR_SEC].map(r => ({ id: 'SEC_' + r.replace(/\./g, '_'), label: r + ' ' + (SEC_TITLE[r] || '') }))));
    pendingBreak = false; i++; continue;
  }
  if (/^%%XREF%%/.test(ln)) {   // 做法一：速查主题开头「相关」行（quickref.py 生成：书签|标签 ;; …）
    const list = ln.replace(/^%%XREF%%\s*/, '').split(';;').map(x => x.trim()).filter(Boolean).map(x => { const k = x.indexOf('|'); return { id: x.slice(0, k), label: x.slice(k + 1) }; });
    if (list.length) body.push(xrefPara(list));
    i++; continue;
  }
  if (/^---\s*$/.test(ln)) { i++; continue; }
  if (/^>\s?/.test(ln)) {
    const buf = [];
    while (i < src.length && /^>\s?/.test(src[i])) buf.push(src[i++].replace(/^>\s?/, ''));
    dumpBlk('quote', buf.join(' '));
    body.push(new ParagraphX({
      children: runs(buf.join(' '), { size: 19 }),
      spacing: { before: 80, after: 120, line: 290 },
      indent: { left: 260 },
      border: { left: { style: BorderStyle.SINGLE, size: 12, color: GRAY, space: 10 } }
    }));
    continue;
  }
  {
    const mb = ln.match(/^(\s*)-\s+(.*)$/);
    if (mb) dumpBlk('bullet', mb[2], { level: Math.min(2, Math.floor(mb[1].length / 2)) });
    if (mb) { body.push(bullet(mb[2], Math.min(2, Math.floor(mb[1].length / 2)))); i++; continue; }
    const mn = ln.match(/^(\s*)\d+\.\s+(.*)$/);
    if (mn) dumpBlk('numbered', mn[2], { level: Math.min(2, Math.floor(mn[1].length / 3)) });
    if (mn) { body.push(numbered(mn[2], Math.min(2, Math.floor(mn[1].length / 3)))); i++; continue; }
  }
  if (!ln.trim()) { i++; continue; }
  /* 表后说明块（2026-09-29 印刷版统一）：注 / 公司差异 / 解释 / 出处 同一缩进、同一字号、左侧细线，连续几行成一块 */
  const TAIL = { indent: { left: 240 } };   // SD-97：表后说明块只缩进，不画左侧细线
  /* M6 警示条（2026-10-02 M8-008）：表外段落「警告：……」与表内 warn 行移出后同一式样——左竖条 + 淡底，
     只有「警告：」两字标红，正文照常（<em> 仍标红）。 */
  { const wm = ln.trim().match(/^(?:<strong>)?警告：(?:<\/strong>)?/);
    if (wm) {
      dumpBlk('warn', ln.trim().slice(wm[0].length), { label: '警告：' });
      body.push(new ParagraphX({
        children: [new TextRun({ text: '警告：', font: FF, size: 19, bold: true, color: BW ? '000000' : RED }),
                   ...runs(ln.trim().slice(wm[0].length), { size: 19 })],
        spacing: { before: 100, after: 100, line: 290 }, indent: { left: 120, right: 80 },
        shading: { type: ShadingType.CLEAR, color: 'auto', fill: PRIORITY_F },
        border: { left: { style: BorderStyle.SINGLE, size: 14, color: PRIORITY_BAR_C, space: 8 } }
      }));
      i++; continue;
    } }
  if (/^(注：|解释：|公司差异：)/.test(ln.trim())) {    // SD-33 解释（灰色）/ SD-34 公司差异、注（标签加粗）
    let t = ln.trim();
    const exp = /^解释：/.test(t);
    { const m = t.match(/^(解释：|公司差异：|注：)([^——]{1,30})——\s*(?:<[^>]+>)*\2[：:]/); if (m) t = t.replace(m[2] + '——', ''); }
    const lab = t.match(/^(注：|公司差异：)/);
    { const lb = t.match(/^(注：|解释：|公司差异：)/)[1]; dumpBlk(exp ? 'exp' : lb === '注：' ? 'note' : 'diff', t.slice(lb.length), { label: lb, ...(exp ? { gray: true } : {}) }); }
    /* SD-130（用户 2026-10-04 选 B）：表后「注：」不再塞进表格末行（窄表会把说明压成窄条），
       改为表格后面的整句段落：淡蓝底 + 左侧蓝色竖条，占满版心宽度；连续几条注连成一块。DOC_NOTES_INROW=1 恢复旧排法 */
    if (!process.env.DOC_NOTES_INROW && /^注：/.test(t)) {
      const NFILL = process.env.DOC_NOTE_FILL || NOTE_BG, NBAR = process.env.DOC_NOTE_BAR || NOTE_BAR;
      body.push(new ParagraphX({
        children: runs('<strong>注：</strong>' + t.slice(2), { size: 18, ...(() => { const nk = unesc(t.slice(2).replace(/<[^>]+>/g, '')).replace(/[^\p{L}\p{N}_]/gu, '').slice(0, 12); const lv = NCOND.get(nk); return lv ? { cs: lv >= 2 ? -10 : -6 } : {}; })() }),
        shading: { type: ShadingType.CLEAR, color: 'auto', fill: NFILL },
        border: { top: { style: BorderStyle.SINGLE, size: 1, color: NFILL, space: 3 }, bottom: { style: BorderStyle.SINGLE, size: 1, color: NFILL, space: 3 },
                  left: NBAR ? { style: BorderStyle.SINGLE, size: 14, color: NBAR, space: 5 } : { style: BorderStyle.SINGLE, size: 1, color: NFILL, space: 5 },
                  right: { style: BorderStyle.SINGLE, size: 1, color: NFILL, space: 5 } },
        indent: { left: 120, right: 120 }, spacing: { before: 30, after: 30, line: 280 }   // SD-228：表后注间距减半
      }));
      i++; continue;
    }
    body.push(new ParagraphX({
      children: exp ? runs('<small>' + t + '</small>') : runs('<strong>' + lab[1] + '</strong>' + t.slice(lab[1].length), { size: 18 }),
      spacing: { before: 10, after: 50, line: 280 }, ...TAIL
    }));
    i++; continue;
  }
  if (/^出处：/.test(ln.trim())) {                 // 表后出处（手册佐证）：灰色小字，紧跟表格
    dumpBlk('src', ln.trim(), { gray: true });
    const t = unesc(ln.trim().replace(/<[^>]+>/g, ''));   // 实体（&lt; &gt;）还原
    body.push(new ParagraphX({
      children: [new TextRun({ text: t, font: FF, size: 16, color: GRAY })],
      spacing: { before: 10, after: 50, line: 260 }, ...TAIL
    }));
    i++; continue;
  }
  if (/^(详见\s|来源：)/.test(ln.trim())) {     // 回查入口行 / 速查区标题下的出处行：小号灰字
    dumpBlk('xref', ln.trim(), { gray: true });
    const under = /^来源：/.test(ln.trim()) || (COMPACT && /^详见\s/.test(ln.trim()));
    body.push(new ParagraphX({
      children: runs((() => {
        let t = ln.trim().replace(/^来源：部分内容待补来源$/, '来源：待补');
        /* 「详见 x.y A-n」内部不断行（SD-137：链接标签里的空格不能换成不断行空格） */
        t = t.replace(/详见 ([^｜]+)$/, (m0, r) => '详见\u00A0' + r.replace(/ /g, '\u00A0')).replace(/<a\u00A0href/g, '<a href');
        return t; })(), { size: 16, color: GRAY }),
      spacing: under ? { before: 0, after: 80 } : { before: 20, after: 160 },
      keepNext: true          // 来源 / 详见行与下文同页，不孤立在页底
    }));
    i++; continue;
  }
  /* 2026-10-17 用户（看 1.10 第 11 条「CDS 故障信息【737-NG】：」）：「小标题加粗加黑或者用其他颜色评估一下」→ 表外独立成段、以「：」结尾的短引导语
     （表前小标题，全书约 150 处）与 SD-180 引导语同样深蓝加粗；注 / 来源行不算。DOC_LEAD=old 时不变 */
  const LONE_LEAD = s => { const pl = s.replace(/<[^>]+>/g, '').trim(); return !LEAD_OLD && !BW && pl.length <= 40 && /[：:]$/.test(pl) && !/^注[：:]/.test(pl); };
  if (COMPACT) {                                   // 速查区表外说明：与表格同字号，表前说明与表格同页
    let j = i + 1; while (j < src.length && !src[j].trim()) j++;
    body.push(P(ln, { size: 18, before: 40, after: 80, keepNext: j < src.length && /^<table/.test(src[j].trim()), ...(LONE_LEAD(ln) ? { bold: true, color: LEAD_C, keepNext: true } : {}) }));
    i++; continue;
  }
  {                                                // 表格前的短说明（≤ 两行）与表格同页，不单独留在上一页
    let j = i + 1; while (j < src.length && !src[j].trim()) j++;
    const beforeTable = j < src.length && /^<table/.test(src[j].trim());
    let k = i - 1; while (k >= 0 && !src[k].trim()) k--;
    const beforeHead = j < src.length && /^#{2,6}\s+/.test(src[j]) && k >= 0 && /^#{2,6}\s+/.test(src[k]);   // 夹在节标题与条目标题之间的节首短说明：与条目同页，不让节标题孤悬页底
    const len = ln.replace(/<[^>]+>/g, '').length;
    dumpBlk('para', ln, LONE_LEAD(ln) ? { lead: true } : {});
    body.push(P(ln, { keepNext: (beforeTable && len <= 120) || (beforeHead && len <= 200), ...(LONE_LEAD(ln) ? { bold: true, color: LEAD_C, keepNext: true } : {}) }));
  }
  i++;
}


/* ---------- 封面 + 目录 ---------- */
const AUTHOR = process.env.DOC_AUTHOR || '';
const PREFACE_SIGNATURE = process.env.DOC_PREFACE_SIGNATURE || AUTHOR;
const editionLabel = (() => {
  const value = String(process.env.DOC_EDITION || '').trim();
  if (!value) return '';
  const suf = String(process.env.DOC_EDITION_SUFFIX || '').trim();   // 1019R6（记录第 49 条）：版本号同一行加署名「版本号 ××××R×　·　YZYBOEING」
  const base = /^版本号(?:\s|$)/.test(value) ? value.replace(/^版本号\s*/, '版本号 ') : `版本号 ${value}`;
  return suf ? base + '　·　' + suf : base;
})();
const noticeRuns = (size = 18, color = '404040') => {
  const value = String(process.env.DOC_NOTICE || '');
  const m = value.match(/^(特别提示[：:])([\s\S]*)$/);
  return m
    ? [new TextRun({ text: m[1], font: FF, size, bold: true, color: '000000' }),
       new TextRun({ text: m[2], font: FF, size, color })]
    : [new TextRun({ text: value, font: FF, size, color })];
};
const rule = (o) => new ParagraphX({
  alignment: AlignmentType.CENTER,
  spacing: { before: o.before || 0, after: o.after || 0, line: 20 },
  children: [new TextRun({ text: '', size: 2 })],
  border: { bottom: { style: BorderStyle.SINGLE, size: o.size || 6, color: o.color || LINE, space: 2 } }
});
/* 封面（2026-09-29 改版，黑白印刷）：上粗细双线 → 机型标签 → 书名 → 副标题 → 下细粗双线 → 各章总览 → 作者 / 版次 → 细框声明 */
const BOXW = PORTRAIT ? 8000 : 10000;
const coverTxt = (text, size, o = {}) => new ParagraphX({
  alignment: AlignmentType.CENTER, spacing: { before: o.before || 0, after: o.after || 0, line: o.line },
  outlineLevel: o.outline ? 0 : undefined,
  children: [new TextRun({ text, font: FF, size, bold: !!o.bold, color: o.color || '000000', characterSpacing: o.cs })]
});
function coverOverview() {
  if (!BOOK || OUTLINE.length < 2) return [];
  const W = [1100, BOXW - 1100];
  const B = () => ({ top: NB, left: NB, right: NB, bottom: NB });   // SD-97：章节列表不画行间分隔线
  const rows = OUTLINE.map((ch, k) => {
    const [cn, ct] = splitChap(ch.text), last = k === OUTLINE.length - 1;
    return new TableRow({ cantSplit: true, children: [
      new TableCell({ width: { size: W[0], type: WidthType.DXA }, borders: B(last), verticalAlign: VerticalAlign.CENTER,
        margins: { top: 20, bottom: 20, left: 0, right: 120 },
        children: [new ParagraphX({ alignment: AlignmentType.RIGHT, children: [new TextRun({ text: chapNo(cn), font: FF, size: 36, bold: true })] })] }),
      new TableCell({ width: { size: W[1], type: WidthType.DXA }, borders: B(last), verticalAlign: VerticalAlign.CENTER,
        margins: { top: 20, bottom: 20, left: 200, right: 0 },
        children: [
          new ParagraphX({ spacing: { line: 280 }, children: [
            new TextRun({ text: cn + (cn ? '　' : ''), font: FF, size: 20, color: GRAY }),
            new TextRun({ text: ct, font: FF, size: 24, bold: true }) ] }),
          ...(ch.desc && PORTRAIT ? [new ParagraphX({ spacing: { before: 10, line: 240 }, children: [new TextRun({ text: ch.desc, font: FF, size: 16, color: GRAY })] })] : [])
        ] })
    ] });
  });
  return [new Table({ rows, alignment: AlignmentType.CENTER, borders: TableBorders.NONE, layout: TableLayoutType.FIXED,
                      width: { size: BOXW, type: WidthType.DXA }, columnWidths: W })];
}
const sideInd = Math.max(0, Math.round(((PORTRAIT ? 11906 : 16838) - M_IN - M_OUT - BOXW) / 2));
/* 单册封面（DOC_SINGLE=1）：题名组落在视觉中心偏上，版次与声明压到页面下部，
   声明不用方框，改细线 + 灰字，整页只有两组粗细双线作为骨架。 */
const NOTE_IND = sideInd + (PORTRAIT ? 900 : 1600);
/* 全书与速查册共用同一套封面提示：两条短灰线围住提示文字，版本号单独置于下方。
   不再使用四边框，避免封面底部像表格；版本号也不属于提示框内容。 */
const coverNoticeBlock = (before = 0) => [
  ...(process.env.DOC_NOTICE ? [
    new ParagraphX({ alignment: AlignmentType.CENTER, spacing: { before, after: 0, line: 20 },
      indent: { left: NOTE_IND, right: NOTE_IND },
      children: [new TextRun({ text: '', font: FF, size: 2 })],
      border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: '808080', space: 2 } } }),
    new ParagraphX({ alignment: AlignmentType.CENTER, spacing: { before: 140, after: 140, line: 290 },
      indent: { left: NOTE_IND, right: NOTE_IND },
      children: noticeRuns(18, '595959') }),
    new ParagraphX({ alignment: AlignmentType.CENTER, spacing: { before: 0, after: 0, line: 20 },
      indent: { left: NOTE_IND, right: NOTE_IND },
      children: [new TextRun({ text: '', font: FF, size: 2 })],
      border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: '808080', space: 2 } } }),
  ] : []),
  ...(editionLabel ? [coverTxt(editionLabel, 18, { before: process.env.DOC_NOTICE ? 220 : before, color: '808080' })] : [])
];
/* 全书封面已有章节总览，底部空间比单册紧：用一个仅带上下边线的段落承载提示，
   再把版本号作为独立段落放在其下。视觉语言与单册一致，但不会把提示推到第 2 页。 */
const coverNoticeCompact = (before = 0) => [
  ...(process.env.DOC_NOTICE ? [new ParagraphX({
    alignment: AlignmentType.CENTER, spacing: { before, after: 0, line: 260 },
    indent: { left: NOTE_IND, right: NOTE_IND },
    border: {
      top: { style: BorderStyle.SINGLE, size: 4, color: '808080', space: 5 },
      bottom: { style: BorderStyle.SINGLE, size: 4, color: '808080', space: 5 }
    },
    children: noticeRuns(18, '595959')
  })] : []),
  ...(editionLabel ? [coverTxt(editionLabel, 18, { before: process.env.DOC_NOTICE ? 20 : before, color: '808080' })] : [])
];
const coverSingle = [
  new ParagraphX({ spacing: { before: 0, after: PORTRAIT ? 2600 : 600 }, children: [] }),
  rule({ size: 24, color: '000000', after: 0 }),   // SD-97：只留上下两条粗线，去掉内侧细线
  coverTxt(process.env.DOC_LABEL || 'B737-NG　/　B737-8', 24, { before: PORTRAIT ? 520 : 280, bold: true, color: '404040', cs: 80 }),
  coverTxt(docTitle, 72, { before: 140, after: 140, bold: true, outline: true }),
  coverTxt(process.env.DOC_SUBTITLE || '', 26, { after: PORTRAIT ? 520 : 280, color: GRAY, cs: 60 }),
  rule({ size: 24, color: '000000', after: 0 }),
  new ParagraphX({ spacing: { before: 0, after: PORTRAIT ? 5200 : 1500 }, children: [] }),
  ...coverNoticeBlock(0),
];
const coverFull = [
  new ParagraphX({ spacing: { before: 0, after: PORTRAIT ? 900 : 150 }, children: [] }),
  rule({ size: 24, color: '000000', after: 0 }),   // SD-97：只留上下两条粗线，去掉内侧细线
  coverTxt(process.env.DOC_LABEL || 'B737-NG　/　B737-8', 24, { before: PORTRAIT ? 560 : 280, bold: true, color: '404040', cs: 80 }),
  coverTxt(docTitle, 76, { before: 120, after: 120, bold: true, outline: true }),
  coverTxt(process.env.DOC_SUBTITLE || '系统 · 运行 · 训练', 26, { after: PORTRAIT ? 560 : 120, color: GRAY, cs: 60 }),
  rule({ size: 24, color: '000000', after: 0 }),
  new ParagraphX({ spacing: { before: 0, after: PORTRAIT ? 600 : 40 }, children: [] }),
  ...coverOverview(),
  ...(AUTHOR ? [coverTxt(AUTHOR, 22, { before: PORTRAIT ? 700 : 200, color: '404040' })] : []),
  ...coverNoticeCompact(AUTHOR ? 40 : (PORTRAIT ? 1200 : 40))
];
/* 2026-10-25 封面方案 A「经典书刊」（用户在 A / B / C 三张样张中选定 A，样张在工作区「封面样张/」）：
   双线页框（只在封面这一节，见 SECTIONS）→ 机型标签（黑体、深蓝、大字距）→ 上粗下细双线 → 书名（思源宋体 Heavy）→ 副标题 → 上细下粗双线
   → 章节两栏（序号中蓝、章号灰、章名黑，行下浅色虚线）→ 特别提示 → 版本号。全部是原生文字（可搜索），章名随大纲自动变。DOC_COVER=old 用旧封面 */
const COVER_A = !SINGLE && BOOK && process.env.DOC_COVER !== 'old';
const fontOf = (n) => ({ ascii: n, hAnsi: n, eastAsia: n, cs: n });
const HEAVY_F = fontOf('Source Han Serif CN Heavy');
const aPara = (children, o = {}) => new ParagraphX({ alignment: AlignmentType.CENTER, spacing: { before: o.before || 0, after: o.after || 0, line: o.line },
  indent: o.ind ? { left: o.ind, right: o.ind } : undefined, border: o.border, outlineLevel: o.outline ? 0 : undefined, children });
const A_RULE_IND = Math.max(0, Math.round((TOTAL - 6800) / 2));   // 双线宽 120mm
const aRule = (style, before) => aPara([new TextRun({ text: '', size: 2 })], { before, line: 20, ind: A_RULE_IND,
  border: { bottom: { style, size: 18, color: INK, space: 1 } } });
function coverAChapters() {
  if (!BOOK || OUTLINE.length < 2) return [];
  const half = Math.ceil(OUTLINE.length / 2), W = [760, 1050, 2900, 1100, 760, 1050, 2900];
  const dot = { style: BorderStyle.DOTTED, size: 4, color: 'B8C4D0' };
  const cell = (w, runs, line) => new TableCell({ width: { size: w, type: WidthType.DXA }, verticalAlign: VerticalAlign.BOTTOM,
    borders: { top: NB, left: NB, right: NB, bottom: line ? dot : NB }, margins: { top: 70, bottom: 70, left: 0, right: 0 },
    children: [new ParagraphX({ children: runs })] });
  const part = (ch) => {
    if (!ch) return [cell(W[0], [], false), cell(W[1], [], false), cell(W[2], [], false)];
    const [cn, ct] = splitChap(ch.text);
    return [cell(W[0], [new TextRun({ text: chapNo(cn) || '附', font: FF, size: 26, bold: true, color: INK2 })], true),
            cell(W[1], [new TextRun({ text: cn === '附录' ? '附　录' : cn, font: FF, size: 18, color: '7A7A7A' })], true),
            cell(W[2], [new TextRun({ text: ct, font: FF, size: 23, color: '1A1A1A' })], true)];
  };
  const rows = [];
  for (let r = 0; r < half; r++) rows.push(new TableRow({ cantSplit: true, children: [...part(OUTLINE[r]), cell(W[3], [], false), ...part(OUTLINE[r + half])] }));
  return [new Table({ rows, alignment: AlignmentType.CENTER, borders: TableBorders.NONE, layout: TableLayoutType.FIXED,
                      width: { size: W.reduce((a, b) => a + b, 0), type: WidthType.DXA }, columnWidths: W })];
}
const coverA = [
  aPara([new TextRun({ text: process.env.DOC_LABEL || 'B737-NG　/　B737-8', font: FF, size: 22, bold: true, color: INK, characterSpacing: 120 })], { before: 1150 }),
  aRule(BorderStyle.THICK_THIN_SMALL_GAP, 240),
  aPara([new TextRun({ text: docTitle, font: HEAVY_F, size: 108, color: '111111', characterSpacing: 150 })], { before: 460, after: 220, outline: true }),
  aPara([new TextRun({ text: process.env.DOC_SUBTITLE || '系统 · 运行 · 训练', font: FF, size: 28, color: GRAY, characterSpacing: 300 })]),
  aRule(BorderStyle.THIN_THICK_SMALL_GAP, 340),
  new ParagraphX({ spacing: { before: 0, after: 760 }, children: [] }),
  ...coverAChapters(),
  ...(process.env.DOC_NOTICE ? [aPara(noticeRuns(18, '555555'), { before: 1000 })] : []),
  ...(editionLabel ? [aPara([new TextRun({ text: editionLabel, font: FF, size: 17, color: '888888' })], { before: 120 })] : [])
];
const cover = SINGLE ? coverSingle : (COVER_A ? coverA : coverFull);
/* 方案 A 双线页框（外细内粗，深蓝）：单面印刷时全书一节、只显示在第一页；双面印刷时加在封面节 */
const coverABorders = (display) => { const ln = (style) => ({ style, size: 18, color: INK, space: 28 });
  return { pageBorders: { display, offsetFrom: 'page', zOrder: 'front' },
           pageBorderTop: ln(BorderStyle.THICK_THIN_SMALL_GAP), pageBorderLeft: ln(BorderStyle.THICK_THIN_SMALL_GAP),
           pageBorderBottom: ln(BorderStyle.THIN_THICK_SMALL_GAP), pageBorderRight: ln(BorderStyle.THIN_THICK_SMALL_GAP) }; };   // LibreOffice 实测：上 / 左用 thickThin 才是外细内粗
/* 目录（2026-09-29 改版）：不用 Word TOC 域，按大纲自行生成——章为灰底粗体行（左粗竖条），节缩进、点线连页码；
   页码为 PAGEREF 域（Word 中全选 F9 刷新），标题可点击跳转。速查区只列章行，31 个主题清单在第零章首页。
   整章成栏：竖版每页一栏，横版每页两栏；一栏放不下的章换到下一栏。 */
function buildToc() {
  if (process.env.DOC_NOTOC === '1') return [];   /* 单章成册：章首页自带本章目录，不再出总目录页 */
  if (!BOOK) return [new TableOfContents('目录', { hyperlink: true, headingStyleRange: '1-2' })];
  if (SINGLE && process.env.DOC_QRDIMS) return [];   /* SD-146 速查版：主题目录与按主题查都由 singleToc 出，不再出通用目录页 */
  const PER = PORTRAIT ? 1 : 2, CAP = PORTRAIT ? 44 : 25, GAP = 800;   // 2026-10-19 批 3：27 时第一栏（第一、二章 26.6 行）连标题放不下一页、目录标题成孤页（B4），改 26；2026-10-27 SD-241 后两栏都排到 25.6 行（一栏两个章行）又成孤页，改 25
  const colW = PORTRAIT ? Math.min(TOTAL, 9000) : Math.floor((TOTAL - GAP) / 2);
  const blocks = OUTLINE.map(ch => {
    const [cn, ct] = splitChap(ch.text);
    const quick = ch.secs.length && ch.secs.every(s => /^QRB_/.test(s.id));
    const ls = [{ chap: true, id: ch.id, cn, ct }];
    if (quick) ls.push({ note: '速查主题清单（共 ' + realSecs(ch).length + ' 项）', id: ch.id, jump: true });
    else ch.secs.filter(s => !s.part).forEach(s => { const [num, text] = splitSec(s.text); ls.push({ id: s.id, num, text }); });
    return ls;
  });
  if (!SINGLE && process.env.DOC_TOPICS && fs.existsSync(process.env.DOC_TOPICS)) {   // SD-149：目录末尾的速查入口；SD-233：前置的「速查目录」列在最前
    try { const dims = JSON.parse(fs.readFileSync(process.env.DOC_TOPICS, 'utf8'));
      const tb = [{ chap: true, id: 'TOPICS', cn: '', ct: TOPICS_AT_END ? '主题目录（速查入口）' : TOPICS_TITLE }].concat(dims.map((d, i) => ({ id: 'TOPICS_D' + i, num: '', text: d.dim })));
      if (TOPICS_AT_END) blocks.push(tb); else blocks.unshift(tb); } catch (e) {}
  }
  const wt = ls => ls.reduce((a, l) => a + (l.chap ? 1.8 : 1), 0);
  const cols = []; let cur = [], cw = 0;
  /* 2026-10-25（用户 1024R6 目录页批注：「直接接到后面，后面的四个章节也一样，不用留空白」）：两栏连续排——逐行装栏，栏满接下一栏，
     不再整章换栏；章标题后至少跟 2 行才放在本栏，否则连标题一起移到下一栏（标题不落栏底） */
  blocks.forEach(b => b.forEach(l => { const w = l.chap ? 1.8 : 1, need = l.chap ? w + Math.min(2, b.length - 1) : w;
    if (cur.length && cw + need > CAP) { cols.push(cur); cur = []; cw = 0; } cur.push(l); cw += w; }));
  if (cur.length) cols.push(cur);
  const out = [];
  for (let pg = 0; pg * PER < cols.length; pg++) {
    /* 标题两页都写「总目录」（用户 2026-09-29）；只有第一页进 PDF 书签，避免重复 */
    out.push(new ParagraphX({ pageBreakBefore: pg > 0 || (!DUPLEX && pg === 0), alignment: AlignmentType.CENTER, spacing: { before: 0, after: 120 },
      outlineLevel: pg ? undefined : 0,
      children: [...(pg ? [] : tocMark()), new TextRun({ text: '目录', font: FF, size: pg ? 28 : 40, bold: true, characterSpacing: pg ? 20 : 60, color: H1_C, style: 'HdrChap' }), SECMARK()] }));
    out.push(rule({ size: 12, color: H1_LINE, after: 0 }));
    if (pg === 0) out.push(new ParagraphX({ spacing: { before: 0, after: 120 }, children: [] }));
    /* 2026-10-02：某一栏行数多（如第四章 23 节）时整页收紧行距，避免整栏被挤到下一页、留下只有标题的空页 */
    const pgCols = cols.slice(pg * PER, pg * PER + PER);
    const tight = pgCols.some(c => wt(c) > 23);
    const pc = pgCols.map(c => c.map((l, k) => tocLine(l, colW, { first: k === 0, tight })));
    out.push(pc.length === 1 && PORTRAIT ? colsTable(pc, colW, GAP) : colsTable(pc.length < PER ? pc.concat([[]]) : pc, colW, GAP));
  }
  if (!TOPICS_AT_END) out.push(...bodyTopicPage());   // SD-139：目录后接「按主题查」（SD-149 起移到第五章后）
  return out;
}
/* 主题线索引（SD-61）：总目录之后、正文之前一页。文件由 DOC_TOPICINDEX 指定（gh-private/主题线索引.md）。
   内容用与正文相同的解析器渲染，因此可以直接写 <table class="ftn">。 */
function buildTopicIndex() {
  const tp = process.env.DOC_TOPICINDEX;
  if (!tp || !fs.existsSync(tp)) return [];
  const out = [new ParagraphX({ pageBreakBefore: true, alignment: AlignmentType.CENTER, spacing: { before: 0, after: 120 },
    outlineLevel: 0,
    children: [new TextRun({ text: '主题线索引', font: FF, size: 40, bold: true, characterSpacing: 60, color: H1_C })] })];
  out.push(rule({ size: 12, color: H1_LINE, after: 0 }));
  out.push(new ParagraphX({ spacing: { before: 0, after: 200 }, children: [] }));
  const lines = fs.readFileSync(tp, 'utf8').split(/\r?\n/);
  let k = 0;
  while (k < lines.length) {
    const ln = lines[k];
    if (/^\s*<table/.test(ln)) {
      const buf = [];
      while (k < lines.length && !/<\/table>/.test(lines[k])) buf.push(lines[k++]);
      buf.push(lines[k++]);
      out.push(...htmlTable(buf.join('\n')));
      out.push(new ParagraphX({ spacing: { before: 0, after: 120 }, children: [] }));
      continue;
    }
    if (ln.trim()) out.push(new ParagraphX({ spacing: { before: 60, after: 60, line: 300 },
      children: runs(ln.trim(), { size: 19 }) }));
    k++;
  }
  if (!DUPLEX) out.push(new ParagraphX({ children: [new PageBreak()] }));
  return out;
}
const tocBody = buildToc();
const toc = [
  ...tocBody,
  /* 「按主题查」以 1pt 段落收尾，第一章封面自带段前分页；这里再加分页符会多出一张空白页（2026-10-05） */
  ...(DUPLEX || TOPICS_DONE ? [] : [new ParagraphX({ children: [new PageBreak()] })])
];
/* 前言（SD-51）：封面之后、目录之前一页。文字来自 DOC_PREFACE 指向的文件（gh-private/前言.md），
   段落首行缩进两字；以「【特别提示】」开头的段落加粗；末尾右下角署名独立取 DOC_PREFACE_SIGNATURE，
   未设置时兼容回退到封面作者。 */
function buildPreface() {
  const pf = process.env.DOC_PREFACE;
  if (!pf || !fs.existsSync(pf)) return [];
  const paras = fs.readFileSync(pf, 'utf8').split(/\n\s*\n/).map(x => x.trim()).filter(Boolean);
  const out = [];
  out.push(new ParagraphX({ pageBreakBefore: !DUPLEX, alignment: AlignmentType.CENTER, spacing: { before: PORTRAIT ? 600 : 200, after: 120 },
    outlineLevel: 0,
    children: [new TextRun({ text: '前言', font: FF, size: 40, bold: true, characterSpacing: 60, color: H1_C, style: 'HdrChap' }), SECMARK()] }));
  out.push(rule({ size: 12, color: H1_LINE, after: 0 }));
  out.push(new ParagraphX({ spacing: { before: 0, after: 360 }, children: [] }));
  const ind = PORTRAIT ? 600 : 1800;
  paras.forEach(t => {
    const tip = /^【特别提示】/.test(t);
    out.push(new ParagraphX({ alignment: AlignmentType.JUSTIFIED, spacing: { before: 0, after: 200, line: 400 },
      indent: { left: ind, right: ind, firstLine: tip ? 0 : 440 },
      children: [new TextRun({ text: t, font: FF, size: 22, bold: tip })] }));
  });
  if (PREFACE_SIGNATURE) out.push(new ParagraphX({
    alignment: AlignmentType.RIGHT,
    spacing: { before: PORTRAIT ? 2200 : 2400, after: 0 },
    indent: { right: ind },
    children: [new TextRun({ text: PREFACE_SIGNATURE, font: FF, size: 22, color: '404040' })]
  }));
  return out;
}
const preface = buildPreface();
/* 1019R6（记录第 49 条）：前言之后的「使用说明」页——文字来自 DOC_USAGE（gh-private/使用说明.md、速查/使用说明.md）：
   「**小标题**」一行 = 深蓝加粗小标题；连续「| … |」行 = 表格（首行表头，按内容定列宽）；其余为段落。 */
function buildUsage() {
  const uf = process.env.DOC_USAGE;
  if (!uf || !fs.existsSync(uf)) return [];
  const out = [];
  out.push(new ParagraphX({ pageBreakBefore: !DUPLEX, alignment: AlignmentType.CENTER, spacing: { before: PORTRAIT ? 400 : 120, after: 120 }, outlineLevel: 0,
    children: [new Bookmark({ id: 'USAGE', children: [new TextRun({ text: '使用说明', font: FF, size: 40, bold: true, characterSpacing: 60, color: H1_C, style: 'HdrChap' })] }), SECMARK()] }));
  out.push(rule({ size: 12, color: H1_LINE, after: 160 }));
  const vis = (t) => { let n = 0; for (const ch of String(t)) n += /[\u2E80-\u9FFF\uFF00-\uFFEF\u2190-\u22FF\u25A0-\u27BF]/.test(ch) ? 2 : 1; return n; };   // ★ ● → 等按全角计
  const tbl = (rows) => {
    const n = Math.max(...rows.map(r => r.length));
    // 1019R6：按最长一行定列宽（9pt：中文 180 twip、半角 90 twip + 边距 + 少量余量），表宽不撑满；超宽时只压长列（T13 / T14）
    const need = Array.from({ length: n }, (_, ci) => Math.max(...rows.map((r, ri) => Math.ceil(vis((n === 2 && ci === 1 && ri > 0 ? '• ' : '') + (r[ci] || '')) * 90 + (ri === 0 || ci === 0 ? 40 : 0) + (n === 2 && ci === 1 && ri > 0 ? 100 : 0)))) + 210 + 160);   // 加点列多算圆点悬挂缩进
    const W = need.slice(); let tot = W.reduce((a, b) => a + b, 0);
    while (tot > TOTAL) { const mx = Math.max(...W); const i = W.indexOf(mx); W[i] -= Math.min(mx - Math.round(TOTAL * 0.12), tot - TOTAL); tot = W.reduce((a, b) => a + b, 0); if (W[i] <= Math.round(TOTAL * 0.12)) break; }
    const TW = W.reduce((a, b) => a + b, 0);
    return new Table({ layout: TableLayoutType.FIXED, columnWidths: W, width: { size: TW, type: WidthType.DXA }, alignment: AlignmentType.CENTER, rows: rows.map((cells, ri) => new TableRow({ cantSplit: true,
      children: Array.from({ length: n }, (_, ci) => new TableCell({ width: { size: W[ci], type: WidthType.DXA },
        shading: { type: ShadingType.CLEAR, color: 'auto', fill: ri === 0 ? HDR_F : 'FFFFFF' },
        borders: { top: { style: BorderStyle.SINGLE, size: 2, color: LINE }, bottom: { style: BorderStyle.SINGLE, size: 2, color: LINE }, left: { style: BorderStyle.SINGLE, size: 2, color: LINE }, right: { style: BorderStyle.SINGLE, size: 2, color: LINE } },
        margins: { top: 30, bottom: 30, left: 120, right: 90 }, verticalAlign: VerticalAlign.CENTER,
        children: [new ParagraphX({ keepNext: ri < rows.length - 1, keepLines: true, alignment: (ri === 0 || ci === 0) ? AlignmentType.CENTER : undefined, children: runs((n === 2 && ci === 1 && ri > 0 ? '• ' : '') + (cells[ci] || ''), { bold: ri === 0 || ci === 0, size: 18 }), spacing: { before: 10, after: 10, line: 260 } })] })) })) });
  };
  const lines = fs.readFileSync(uf, 'utf8').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    if (!l) continue;
    if (/^\|/.test(l)) {
      const rows = [];
      while (i < lines.length && /^\|/.test(lines[i].trim())) {
        const t = lines[i].trim();
        if (!/^\|[\s|:-]+\|$/.test(t)) rows.push(t.replace(/^\||\|$/g, '').split('|').map(x => x.trim()));
        i++;
      }
      i--; out.push(tbl(rows)); if (lines.slice(i + 1).some(x => x.trim())) out.push(new ParagraphX({ spacing: { before: 0, after: 80 }, children: [] })); continue;   // 1019R6：末尾的表后不留空段（表排到页底时空段会单独占一页）
    }
    const h = /^\*\*(.+)\*\*$/.exec(l);
    if (h) { out.push(new ParagraphX({ keepNext: true, spacing: { before: 120, after: 80 }, children: [new TextRun({ text: h[1], font: FF, size: 22, bold: true, color: LEAD_C })] })); continue; }
    out.push(new ParagraphX({ spacing: { before: 0, after: 100, line: 300 }, children: runs(l, { size: 20 }) }));
  }
  return out;
}
const usage = buildUsage();
const front = cover.concat(preface, usage, toc, buildTopicIndex());

/* ---------- 分节与页眉页脚 ---------- */
const PAGE = {
  size: PORTRAIT ? { width: 11906, height: 16838, orientation: PageOrientation.PORTRAIT }
                 : { width: 11906, height: 16838, orientation: PageOrientation.LANDSCAPE },
  margin: { top: M_TOP, bottom: M_BOT, left: M_IN, right: M_OUT, header: M_HDR, footer: M_FTR }
};
const CONTENT_W = (PORTRAIT ? 11906 : 16838) - M_IN - M_OUT;
const hdrFont = FF;
const emptyHF = () => ({ header: new Header({ children: [new ParagraphX({ children: [] })] }),
                         footer: new Footer({ children: [new ParagraphX({ children: [] })] }) });
/* SD-97：页眉内容移到页脚（顶端留空、不画线）；保留 hdrPara 供前言 / 目录分节（双面）使用。
   旧注：页眉：书名 + 当前章名（STYLEREF 域），下细线。单面：左书名右章名；双面：奇数页（右页）章名靠外（右），偶数页（左页）书名靠外（左） */
const hdrPara = (left, right) => new ParagraphX({
  tabStops: [{ type: TabStopType.RIGHT, position: CONTENT_W }],
  border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: LINE, space: 4 } },
  children: [
    ...(left ? [left()] : []),
    new TextRun({ text: '\t', size: 16 }),
    ...(right ? [right()] : [])
  ]
});
/* 页眉书名：页眉没有机型标签，写全机型（DOC_HEADER，缺省为书名） */
const titleRun = () => new TextRun({ text: process.env.DOC_HEADER || docTitle, font: hdrFont, size: 16, color: GRAY });
/* 占位文字，生成后在页眉 XML 里换成 STYLEREF 复杂域（docx 库只能写 fldSimple，LibreOffice 不渲染无缓存值的 fldSimple，原页眉章名因此一直空白） */
const chapRun = () => new TextRun({ text: '§HDRCHAP§', font: hdrFont, size: 16, color: GRAY });
const secRun = () => new TextRun({ text: '§HDRSEC§', font: hdrFont, size: 16, color: GRAY });
/* 页码：「第」「页」与页码域分成独立的段，页码域用占位文字、生成后换成 PAGE 复杂域——
   docx 库把三者写在同一个 run 里，LibreOffice 读进来时域后面的数字和「页」不继承 8pt，会大一号 */
const pageRun = () => [new TextRun({ text: '第 ', font: hdrFont, size: 16, color: GRAY }),
  new TextRun({ text: '§HDRPAGE§', font: hdrFont, size: 16, color: GRAY }),
  new TextRun({ text: ' 页', font: hdrFont, size: 16, color: GRAY })];
const tocRun = () => new TextRun({ text: '目　录', font: hdrFont, size: 16, color: GRAY });
const prefRun = () => new TextRun({ text: '前　言', font: hdrFont, size: 16, color: GRAY });
const footPara = (align) => new ParagraphX({ alignment: align, children: pageRun() });
/* SD-97 页脚（用户选方案 C）：顶端不放页眉；右下角一行「章名　节名 ｜ 第 X 页」（单册「册名　块名 ｜ 第 X 页」），
   不画横线，导航与页码之间一根浅灰短竖线；导航与页码同为 8pt 灰字。章首页 / 前言 / 总目录只有章名。 */
const footNav = () => new ParagraphX({
  alignment: AlignmentType.RIGHT,
  children: [SINGLE ? titleRun() : chapRun(), new TextRun({ text: '　', size: 16, color: GRAY }), secRun(),
    new TextRun({ text: '　｜　', size: 16, color: 'BFBFBF' }), ...pageRun()]
});
/* 2026-10-11 报栏式按主题查：节的 children 里遇到哨兵 {__cols: n} 就切成新的连续节（type CONTINUOUS，n 栏）；后续节不设页眉页脚（沿用前节） */
function expandCols(sec) {
  if (!sec.children.some(x => x && x.__cols)) return [sec];
  const out = []; let cur = [], cols = 1, first = true;
  const close = () => {
    if (!cur.length && !first) return;
    const colProp = cols > 1 ? { column: { count: cols, space: 300, equalWidth: true } } : {};
    out.push(first ? { ...sec, properties: { ...sec.properties, ...colProp }, children: cur }
                   : { properties: { page: PAGE, type: SectionType.CONTINUOUS, ...colProp }, children: cur });
    first = false; cur = [];
  };
  for (const x of sec.children) { if (x && x.__cols) { close(); cols = x.__cols; } else cur.push(x); }
  close();
  return out;
}
let SECTIONS;
/* SD-218：fit_fix 判定要移到下一页的表——回溯它前面「与下段同页」的标题 / 要点 / 表前说明串，在串首加段前分页；
   前面没有这样的段（如大表拆开后的后半）就插一个空段落分页。串首本来就分页（节 / 章标题）的不再加。 */
for (let t = body.length - 1; t >= 0; t--) {
  if (!(body[t] instanceof Table) || !BRK_TABLES.has(body[t])) continue;
  let k = t - 1;
  while (k >= 0 && PARA_OPTS.has(body[k]) && PARA_OPTS.get(body[k]).keepNext && !PARA_OPTS.get(body[k]).pageBreakBefore) k--;   // 「同页」插图的图注与表同页：随表一起走
  if (k >= 0 && PARA_OPTS.has(body[k]) && PARA_OPTS.get(body[k]).pageBreakBefore && PARA_OPTS.get(body[k]).keepNext) continue;   // 串首是分页的标题：表已在页首
  let st = k + 1;
  /* 2026-10-22（速查第 355 条：标题、要点和一行说明留在上一页，说明段与表下移）：串首前只隔一两段正文、再往前是本条标题串——分页加在本条标题上，整条一起走 */
  if (!(PARA_OPTS.has(body[st]) && PARA_OPTS.get(body[st]).heading)) { let k2 = k, body2 = 0;   // 串首已是本条标题：不再往前越过它（1022R3 完整版第 490 页：把上一条也带走，留下只有三条注的半空页）
    while (k2 >= 0 && body2 < 2 && PARA_OPTS.has(body[k2]) && !FIG_PARAS.has(body[k2]) && !PARA_OPTS.get(body[k2]).keepNext && !PARA_OPTS.get(body[k2]).pageBreakBefore && !PARA_OPTS.get(body[k2]).heading) { k2--; body2++; }
    let h = k2; while (h >= 0 && PARA_OPTS.has(body[h]) && PARA_OPTS.get(body[h]).keepNext && !PARA_OPTS.get(body[h]).heading && !PARA_OPTS.get(body[h]).pageBreakBefore) h--;
    if (body2 && h >= 0 && PARA_OPTS.has(body[h]) && PARA_OPTS.get(body[h]).heading && PARA_OPTS.get(body[h]).keepNext) {
      if (PARA_OPTS.get(body[h]).pageBreakBefore) continue;   // 本条标题本来就分页：表已随条目在页首
      st = h; } }
  if (st < t) { body[st] = new ParagraphX({ ...PARA_OPTS.get(body[st]), pageBreakBefore: true }); continue; }
  body.splice(t, 0, new ParagraphX({ pageBreakBefore: true, spacing: { before: 0, after: 0, line: 20 }, children: [new TextRun({ text: '', size: 2 })] }));
  for (let c = 0; c < CHAP_IDX.length; c++) if (CHAP_IDX[c] > t) CHAP_IDX[c]++;
}
/* 2026-10-22（1022R2 完整版第 63 页只剩节标题「1.4 自动飞行」）：紧跟在标题后面的段落 / 分页段不另起一页——
   否则标题被甩在上一页页底（标题本来就「与下段同页」，分页加在它后面等于把标题孤立）；分页段直接去掉，段前分页改为不分页 */
for (let t = 1; t < body.length; t++) {
  const prev = PARA_OPTS.get(body[t - 1]), cur = PARA_OPTS.get(body[t]);
  if (!prev || !cur || !cur.pageBreakBefore || !prev.heading || !prev.keepNext) continue;
  if (!(cur.children || []).length && !cur.heading) { body.splice(t, 1); for (let c = 0; c < CHAP_IDX.length; c++) if (CHAP_IDX[c] > t) CHAP_IDX[c]--; t--; continue; }
  body[t] = new ParagraphX({ ...cur, pageBreakBefore: false });
}
/* 2026-10-22（速查 V2 末页空白页）：全书最后一张表后面必需的那个段落只占 1pt——正常高度的空段在表排满页底时会被挤成单独一页 */
{ const TINY = () => new ParagraphX({ spacing: { before: 0, after: 0, line: 20, lineRule: 'exact' }, children: [new TextRun({ text: '', size: 2 })] });
  let li = body.length - 1;
  while (li >= 0 && PARA_OPTS.has(body[li]) && !(PARA_OPTS.get(body[li]).children || []).length && !PARA_OPTS.get(body[li]).pageBreakBefore) li--;
  if (li >= 0 && body[li] instanceof Table) { body.splice(li + 1); body.push(TINY()); } }
if (!DUPLEX) {
  /* 2026-10-25 封面方案 A：双线页框是节属性，LibreOffice 不认「只在第一页」（firstPage 实测后面每页都有框）——封面单独一节带框，其余照旧一节 */
  SECTIONS = [...(COVER_A ? [{ properties: { page: { ...PAGE, borders: coverABorders('allPages') } },
                               headers: { default: emptyHF().header }, footers: { default: emptyHF().footer }, children: cover }] : []), {
    properties: { page: PAGE, titlePage: !COVER_A },
    /* SD-97：顶端不放页眉；章名 / 节名与页码同在页脚一行（封面不显示） */
    headers: { first: emptyHF().header, default: emptyHF().header },
    footers: { first: emptyHF().footer, default: new Footer({ children: [footNav()] }) },
    children: (COVER_A ? front.slice(cover.length) : front).concat(body, TOPICS_AT_END ? bodyTopicPage() : [], abbrPage())   // SD-149：第五章之后的速查入口；SD-209：附录缩写表
  }].flatMap(expandCols);
} else {
  const HF = {
    headers: { default: emptyHF().header, even: emptyHF().header },      // SD-97：章名 / 节名移到页脚
    footers: { default: new Footer({ children: [footNav()] }),
               even: new Footer({ children: [footNav()] }) }
  };
  const e = emptyHF(), e2 = emptyHF();
  const starts = CHAP_IDX.length ? CHAP_IDX : [body.length];
  SECTIONS = [
    /* 封面：单独一节，无页眉页脚（背面空白页同样无页眉页脚） */
    { properties: { page: COVER_A ? { ...PAGE, borders: coverABorders('allPages') } : PAGE, titlePage: true },
      headers: { first: e.header, default: e.header, even: e2.header },
      footers: { first: e.footer, default: e.footer, even: e2.footer },
      children: cover },
    /* 前言：从右页开始，页眉写「前言」 */
    ...(preface.length ? [{ properties: { page: PAGE, type: SectionType.ODD_PAGE },
      headers: { default: emptyHF().header, even: emptyHF().header },   // SD-97
      footers: HF.footers, children: preface }] : []),
    ...(usage.length ? [{ properties: { page: PAGE, type: SectionType.ODD_PAGE },
      headers: { default: emptyHF().header, even: emptyHF().header }, footers: HF.footers, children: usage }] : []),
    /* 目录：从右页开始；页眉外侧固定写「目录」（STYLEREF 在目录页会取到第零章，不用） */
    { properties: { page: PAGE, type: SectionType.ODD_PAGE },
      headers: { default: emptyHF().header, even: emptyHF().header },   // SD-97
      footers: HF.footers, children: toc.concat(body.slice(0, starts[0])) },
    /* 每章一节，从右页开始；章首页（节内第一页）不排页眉页脚 */
    ...starts.map((st, k) => { const f = emptyHF();
      return { properties: { page: PAGE, type: SectionType.ODD_PAGE, titlePage: true },
               headers: { ...HF.headers, first: f.header }, footers: { ...HF.footers, first: f.footer },
               children: body.slice(st, k + 1 < starts.length ? starts[k + 1] : body.length) }; }),
    /* SD-149（2026-10-06 用户）：第五章之后的速查入口「按主题查」（五种查法），从右页开始 */
    ...(() => { if (!TOPICS_AT_END) return []; const tp = bodyTopicPage(); return tp.length ? [{ properties: { page: PAGE, type: SectionType.ODD_PAGE },
      headers: { default: emptyHF().header, even: emptyHF().header }, footers: HF.footers, children: tp }] : []; })(),
    ...(() => { const ap = abbrPage(); return ap.length ? [{ properties: { page: PAGE, type: SectionType.ODD_PAGE },
      headers: { default: emptyHF().header, even: emptyHF().header }, footers: HF.footers, children: ap }] : []; })()
  ].flatMap(expandCols);
}

const doc = new Document({
  title: process.env.DOC_HEADER || docTitle, creator: process.env.DOC_PREFACE_SIGNATURE || 'YZYBOEING',   // SD-234（顾问 1024R1 终检）：全书名写进文档属性（全书无页眉，书名只在封面）
  features: { updateFields: true },
  numbering: {
    config: [{
      reference: 'num',
      levels: [0, 1, 2].map(l => ({
        level: l, format: 'decimal', text: `%${l + 1}.`, alignment: AlignmentType.START,
        style: { paragraph: { indent: { left: 340 + l * 340, hanging: 300 } } }
      }))
    }]
  },
  styles: {
    default: { document: { run: { font: FF, size: 20 } } },
    characterStyles: [{ id: 'HdrChap', name: 'HdrChap' }, { id: 'HdrSec', name: 'HdrSec' }],
    paragraphStyles: [
      { id: 'Heading1', name: 'Heading 1', basedOn: 'Normal', next: 'Normal', quickFormat: true,
        paragraph: { outlineLevel: 0 },
        run: { size: 30, bold: true, color: '000000', font: FF } },
      { id: 'Heading2', name: 'Heading 2', basedOn: 'Normal', next: 'Normal', quickFormat: true,
        paragraph: { outlineLevel: 1 },
        run: { size: 24, bold: true, color: '000000', font: FF } },
      { id: 'Heading3', name: 'Heading 3', basedOn: 'Normal', next: 'Normal', quickFormat: true,
        paragraph: { outlineLevel: 2 },
        run: { size: 21, bold: true, color: '000000', font: FF } },
      { id: 'Heading4', name: 'Heading 4', basedOn: 'Normal', next: 'Normal', quickFormat: true,
        paragraph: { outlineLevel: 3 },
        run: { size: 20, bold: true, color: '000000', font: FF } }
    ]
  },
  evenAndOddHeaderAndFooters: DUPLEX,
  sections: SECTIONS
});

// TBL_DUMP=1（sync.sh 默认）只要 TBL_DUMP_F 的列宽导出；签名导出只在 fit_fix 传了真实路径时写（以前会在当前目录写出名为「1」的文件，两次误入 gh-private）
if (process.env.TBL_DUMP && process.env.TBL_DUMP !== '1') fs.writeFileSync(process.env.TBL_DUMP, TBL_DUMPS.map(x => JSON.stringify(x)).join('\n') + '\n');
if (CELL_DUMP_F) {
  require('child_process').execFileSync('python3',
    [require('path').join(__dirname, 'check_model_symmetry.py'), CELL_DUMP_F], { stdio: 'inherit' });
  console.log('DOC_DUMP_CELLS 写出 ' + CELL_DUMP_F + '（未打包 Word）');
  process.exit(0);
}
Packer.toBuffer(doc).then(async b => {
  {
    /* SD-71：rowSpan 生成的合并延续格是空段落 <w:p/>，不带「与下段同页」；LibreOffice 要求表内段落全都设了才整表不拆。
       同一行其他格已设 keepNext 时，给延续格补上。 */
    const JSZip0 = require('jszip');
    const z0 = await JSZip0.loadAsync(b);
    let dx = await z0.file('word/document.xml').async('string');
    let nfix = 0;
    dx = dx.replace(/<w:tr[ >][\s\S]*?<\/w:tr>/g, tr => {
      if (!tr.includes('<w:keepNext/>') || !tr.includes('w:vMerge w:val="continue"')) return tr;
      return tr.replace(/(<w:tc><w:tcPr><w:vMerge w:val="continue"\/>[\s\S]*?<\/w:tcPr>)<w:p\/>/g, (m0, pre) => { nfix++; return pre + '<w:p><w:pPr><w:keepNext/></w:pPr></w:p>'; });
    });
    /* 2026-10-22（速查 1021R4 末页空白页）：文档以「表格 + 无文字段落」结尾时，把这个段落换成 1pt——正常高度的空段在表排满页底时会被挤成单独一页 */
    { const m0 = dx.match(/<\/w:tbl>(<w:p>(?:(?!<w:p>)[\s\S])*?<\/w:p>)(<w:sectPr>(?:(?!<w:sectPr>)[\s\S])*?<\/w:sectPr><\/w:body><\/w:document>)\s*$/);
      if (m0 && !/<w:t[^>]*>[^<]+<\/w:t>/.test(m0[1])) { dx = dx.slice(0, m0.index) + '</w:tbl><w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/></w:pPr><w:r><w:rPr><w:sz w:val="2"/><w:szCs w:val="2"/></w:rPr><w:t></w:t></w:r></w:p>' + m0[2]; nfix++; } }
    if (nfix) { z0.file('word/document.xml', dx); b = await z0.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }); }
    if (process.env.FIT_LOG) console.error('vMerge keepNext 补 %d 格', nfix);
  }
  {
    /* SD-96：页眉占位换成 STYLEREF 复杂域（沿用占位文字的字体、字号、颜色） */
    const JSZipH = require('jszip');
    const zh = await JSZipH.loadAsync(b);
    let nh = 0;
    for (const name of Object.keys(zh.files).filter(n => /^word\/(header|footer)\d+\.xml$/.test(n))) {
      const hx = await zh.file(name).async('string');
      const hx2 = hx.replace(/<w:r>(<w:rPr>(?:(?!<\/w:r>)[\s\S])*?<\/w:rPr>)?<w:t[^>]*>§HDR(CHAP|SEC|PAGE)§<\/w:t><\/w:r>/g, (m0, rp, k) => {
        nh++; rp = rp || '';
        const instr = k === 'PAGE' ? 'PAGE' : 'STYLEREF "' + (k === 'CHAP' ? 'HdrChap' : 'HdrSec') + '"';
        return '<w:r>' + rp + '<w:fldChar w:fldCharType="begin"/></w:r><w:r>' + rp + '<w:instrText xml:space="preserve"> ' + instr + ' </w:instrText></w:r>'
          + '<w:r>' + rp + '<w:fldChar w:fldCharType="separate"/></w:r><w:r>' + rp + '<w:t xml:space="preserve"> </w:t></w:r><w:r>' + rp + '<w:fldChar w:fldCharType="end"/></w:r>';
      });
      /* 页脚「第 X 页」整段链到目录（TOC_MAIN）；没有目录书签的文档不加。
         2026-10-11 用户：「把速查手册右下角的页码改成返回按主题查的主题页面」（选「保留页码，改跳按主题查」）——速查单册链到 TOPICS */
      const FOOT_ANCHOR = TOPICS_DONE ? 'TOPICS' : 'TOC_MAIN';   // 1019R6（记录第 49 条）：完整版页码也改回「主题目录」，两本统一
      let hx3 = hx2;
      if (TOC_MARKED || FOOT_ANCHOR === 'TOPICS') hx3 = hx2.replace(/(<w:r>(?:(?!<w:r>)[\s\S])*?<w:t[^>]*>第 <\/w:t><\/w:r>[\s\S]*?<w:t[^>]*> 页<\/w:t><\/w:r>)/g, m => (nh++, '<w:hyperlink w:anchor="' + FOOT_ANCHOR + '" w:history="1">' + m + '</w:hyperlink>'));
      if (hx3 !== hx) zh.file(name, hx3);
    }
    if (nh) b = await zh.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  }
  if (BOLDF && BOLDF !== MAIN) {
    /* 字体比选（2026-10-01）：正文用中间字重（如思源宋体 Medium）时，粗体要用该字族真正的 Bold 字形，不让排版软件模拟加粗：
       把带 <w:b/> 的 rPr 里的正文字体名换成 DOC_FONT_BOLD（如「Source Han Serif CN」，其 Bold 字形即 SemiBold / Bold） */
    const JSZipB = require('jszip');
    const zb = await JSZipB.loadAsync(b);
    const esc = MAIN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    let nb = 0;
    for (const name of Object.keys(zb.files).filter(n => /^word\/(document|styles|header\d+|footer\d+)\.xml$/.test(n))) {
      const x = await zb.file(name).async('string');
      const x2 = x.replace(/<w:rPr>(?:(?!<\/w:rPr>)[\s\S])*?<\/w:rPr>/g, rp => {
        if (!/<w:b\/>|<w:b w:val="(true|1|on)"\/>/.test(rp)) return rp;
        const r2 = rp.replace(new RegExp('"' + esc + '"', 'g'), '"' + BOLDF + '"');
        if (r2 !== rp) nb++;
        return r2;
      });
      if (x2 !== x) zb.file(name, x2);
    }
    if (nb) b = await zb.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  }
  if (DUPLEX) {
    /* docx 库不支持镜像页边距：生成后在 settings.xml 里补 <w:mirrorMargins/>（内侧 = left，外侧 = right） */
    const JSZip = require('jszip');
    const zip = await JSZip.loadAsync(b);
    let st = await zip.file('word/settings.xml').async('string');
    if (!/<w:mirrorMargins/.test(st)) {
      const after = /<w:(defaultTabStop|evenAndOddHeaders|characterSpacingControl|compat|updateFields|rsids|mathPr|themeFontLang|clrSchemeMapping|decimalSymbol|listSeparator|trackRevisions|doNotTrackMoves|documentProtection|autoFormatOverride|styleLockTheme|styleLockQFSet|defaultTableStyle|bookFoldPrinting|bookFoldRevPrinting|bookFoldPrintingSheets|gutterAtTop|hideSpellingErrors|hideGrammaticalErrors|activeWritingStyle|proofState|formsDesign|attachedTemplate|linkStyles|stylePaneFormatFilter|stylePaneSortMethod|documentType|mailMerge|revisionView)\b/;
      const m = st.match(after);
      st = m ? st.replace(m[0], '<w:mirrorMargins/>' + m[0]) : st.replace(/(<w:settings[^>]*>)/, '$1<w:mirrorMargins/>');
      zip.file('word/settings.xml', st);
    }
    b = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  }
  fs.writeFileSync(OUT, b); console.log('written ' + OUT + '  (' + body.length + ' blocks；按版心高缩小的图 ' + FIG_CAPPED.n + ' 张)' + (BW ? ' [黑白]' : '') + (DUPLEX ? ' [双面]' : ''));
});
function secSig(s) { return s + (dupSigs().has(s) && CUR_SEC ? '@' + CUR_SEC : ''); }   // 2026-11-10：同文表签名加节号——列宽 / 拆表 / 收窄 / 借宽记录与移页压缩记录用同一个签名（第三次重建发现列宽各处签名漏加节号）
