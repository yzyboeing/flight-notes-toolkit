#!/usr/bin/env python3
"""check_src.py —— 源码级校验，不依赖 LibreOffice

用法：
    python3 check_src.py [--src notes_src] [--quiet]

在 vault 根目录执行。检查项（任一失败退出码为 1）：
  1. front matter 缺失 / 无 id
  2. id 重复
  3. id 与文件名前缀不一致（警告，不致命）
  4. 双链指向不存在的笔记
  5. HTML 标签开闭不配对（em / strong / td / th / tr / table）
  6. 行首项目符号（▪ • - *）—— 会被 OneNote 转成列表，且渲染器不认
  7. 表格首行 colspan 合计与表内最大列数不符
     —— build_docx.js 的 nCols 只按首行推算，首行 colspan 写错会静默算错整表列宽
  8. MANIFEST.txt 条目数与实际笔记数不符（警告）

本脚本查的是源头。原与 verify.py（查 PDF 排版结果）互补；PDF 成品 12-05 停用，verify 归档（SD-297）。
"""
import json, io, os, re, subprocess, sys, glob, collections
from html import unescape

def _arg(flag, default):
    return sys.argv[sys.argv.index(flag) + 1] if flag in sys.argv else default

SRC   = os.path.abspath(_arg('--src', 'notes_src'))
QUIET = '--quiet' in sys.argv

FM      = re.compile(r'\A---\n(.*?)\n---\n', re.S)
WIKI    = re.compile(r'\[\[([^\]|]+?)(?:\|([^\]]+))?\]\]')
BULLET  = re.compile(r'(?m)^\s*(?:[▪•]|[-*]\s)')
TAGS    = ('em', 'strong', 'td', 'th', 'tr', 'table')
TABLE   = re.compile(r'<table[^>]*>[\s\S]*?</table>', re.I)
TR      = re.compile(r'<tr([^>]*)>([\s\S]*?)</tr>')
CELL    = re.compile(r'<(td|th)([^>]*)>([\s\S]*?)</\1>')
COLSPAN = re.compile(r'colspan="(\d+)"')
FORBIDDEN_MARKS = re.compile(r'〔待补[^〕]{0,12}〕|\[待补[^\]]{0,12}\]|〔待确认〕|\[待确认\]|【缺失[^】]{0,20}】|待核实|待核对|待原件补充|待补充来源|部分内容待补来源|手册未写|手册中未见|原文未收录')   # SD-48 / SD-50：终稿不允许任何待补、待核类备注


def shared_power_difference_covered(summary, title, cells):
    """核对共有差异中明确列名的检查单及两型完整结论。"""
    normalize = lambda value: re.sub(r'\s+', '', value)
    plain = lambda value: re.sub(r'<[^>]+>', '', value)
    if len(cells) != 3 or normalize(plain(cells[0])) != '仅剩一个主交流电源后':
        return False
    for row in re.findall(r'(?s)<tr[^>]*>(.*?)</tr>', summary):
        shared = re.findall(r'(?s)<td[^>]*>(.*?)</td>', row)
        if len(shared) != 3 or normalize(plain(shared[0])) != '仅剩一个主交流电源后（APU不可用）':
            continue
        ending = re.fullmatch(r'计划在最近合适机场着陆；((?:《[^》]+》)+)检查单结束，其余检查单直接进入下一步。', normalize(shared[1]))
        prefix = '计划在最近合适机场着陆，然后'
        maximum = normalize(shared[2])
        if not ending or not maximum.startswith(prefix):
            continue
        names = re.findall(r'《([^》]+)》', ending.group(1))
        if title.strip('《》') not in names:
            continue
        return normalize(cells[1]) == '检查单结束' and normalize(cells[2]) == maximum[len(prefix):]
    return False


def table_widths(block):
    """返回该表块每一行的列宽合计（colspan 累加）。"""
    out = []
    for _cls, inner in TR.findall(block):
        out.append(sum(int(COLSPAN.search(at).group(1)) if COLSPAN.search(at) else 1
                       for _tag, at, _txt in CELL.findall(inner)))
    return out

def table_occupancy(block):
    """返回每一行实际占用的列数（本行单元格的 colspan，加上上方 rowspan 延伸下来的占位）。"""
    occ = {}
    rows = TR.findall(block)
    for ri, (_cls, inner) in enumerate(rows):
        for _tag, at, _txt in CELL.findall(inner):
            cs = int(COLSPAN.search(at).group(1)) if COLSPAN.search(at) else 1
            m = re.search(r'rowspan="(\d+)"', at)
            for i in range(int(m.group(1)) if m else 1):
                occ[ri + i] = occ.get(ri + i, 0) + cs
    return [occ.get(i, 0) for i in range(len(rows))]

errors, warns = [], []


def rel(p):
    return os.path.relpath(p, SRC)


# 相关故障行只并列检查单名时，机型标记属于对应名称，不是正文混写。
RELATED_CHECKLISTS = re.compile(
    r'[ \t]*注[：:]\s*相关故障——(?:《[^》\n]+》)*'
    r'《[^》\n]+》[ \t]*【737-NG】[ \t]*[/／][ \t]*《[^》\n]+》[ \t]*【737-8】'
    r'(?:《[^》\n]+》)*[。.]?[ \t]*'
)

def find_type_mixtures(text):
    """同格或同段显式混写，两种标记必须完整出现；返回准确原始偏移。"""
    masked = list(text)
    spans = []
    def hide(start, end):
        for i in range(start, end):
            if masked[i] != '\n': masked[i] = ' '
    for m in re.finditer(r'<!--.*?-->', text, re.S): hide(m.start(), m.end())
    clean = ''.join(masked)
    for m in re.finditer(r'<t[dh]\b[^>]*>.*?</t[dh]>', clean, re.S | re.I):
        spans.append(('cell', m.start(), m.end()))
    for m in re.finditer(r'<table\b.*?</table>', clean, re.S | re.I): hide(m.start(), m.end())
    outside = ''.join(masked)
    for m in re.finditer(r'(?m)(?:^[^\S\n]*\S[^\n]*(?:\n(?![ \t]*\n)[^\n]*)*)', outside):
        if m.group().lstrip().startswith(('#', '%%FIG')): continue
        spans.append(('paragraph', m.start(), m.end()))
    out = []
    for kind, start, end in sorted(spans, key=lambda x: x[1]):
        block = clean[start:end]
        if kind == 'paragraph' and RELATED_CHECKLISTS.fullmatch(block.rstrip("\n")):
            continue
        if '【737-NG】' in block and '【737-8】' in block:
            plain = re.sub(r'<[^>]+>|\s+', '', block)
            out.append({'kind': kind, 'offset': start, 'line': text.count('\n', 0, start) + 1, 'fragment': plain[:24]})
    return out

NOTE_LINE = re.compile(r'^[ \t]*注[：:](.*)$', re.M)
NOTE_META = re.compile(r'中文\s*(?:QRH|FCOM|FCTM|AFM).{0,12}(?:译作|译为|措辞|写作)|'
                       r'(?:属|仅为|只是)(?:中英文)?翻译差异|本表以.{0,24}为准|本机队|'
                       r'两型.{0,12}(?:只是|仅)措辞不同')


def check_note_lines(body, filename, offset=0):
    notes = [[], [], []]
    headings = list(re.finditer(r'^### (.+)$', body, re.M))
    for index, heading in enumerate(headings):
        end = headings[index + 1].start() if index + 1 < len(headings) else len(body)
        start = heading.end()
        matches = list(NOTE_LINE.finditer(body, start, end))
        line = offset + body.count('\n', 0, heading.start()) + 1
        if len(matches) >= 4:
            notes[0].append(f'{filename}:{line}「{heading[1]}」{len(matches)} 行')
        for match in matches:
            line = offset + body.count('\n', 0, match.start()) + 1
            text = re.sub(r'<[^>]*>', '', match[1]).strip()
            if not text:
                notes[1].append(f'{filename}:{line}')
            if NOTE_META.search(text):
                notes[2].append(f'{filename}:{line}「{NOTE_META.search(text)[0]}」')
    return notes


# 规则号 S39 / S40 / S41 / S42（2026-11-20 规则瘦身，现行规则 3.2、3.5）：注数与表题的数字规则机判。
# S39 同一条目注 ≥ 5 行（错误；≥ 4 仍由 S15 提示）。S40 一条里连续两张表之间没有表题或正文（警告，只隔空行 / 注释的算；%%TABPAIR%% 并排组不算）。
# S41 第五章 <!-- callouts --> 受管块正上方有表题（错误；第五章骨架段名如「检查单与重要项目说明：」不算）。S42 「注：补充——」后接 <br> 的机械合并注（错误）。
SKELETON_LABELS = {'判断与决策参考', '背景知识', '结构说明', '检查单与重要项目说明', '两型检查单差异', '现象', '处置思路', '处置'}


INLINE_IMG = re.compile(r'<img\b[^>]*?\bsrc="(figures/[^"]+)"')


def missing_inline_images(body, src_root):
    """L6b（12-05 晚）：正文表格里 <img src="figures/…"> 引用的图必须在磁盘上。
    L6 只查 %%FIG%% 行；S10 比 git 索引、且正则遇空格截断——12-05 误移一张文件名带空格的格内灯图（座舱温度高BAT BUS SECT 2…）两处都没拦住，门禁出 Word 时才炸。"""
    return sorted({m for m in INLINE_IMG.findall(body) if not os.path.exists(os.path.join(src_root, m))})


LAMP_ROW = re.compile(r'<tr>\s*<td>\s*(?:<strong>)?\s*信号灯\s*(?:</strong>)?\s*</td>')


# R5（SD-154）：同一条目里同表头的两张表、中间只隔注——合成一张（12-05 第二批从 check_layout 移来：PDF 总检查归档，这条是源文件检查，保留）
R5_EXEMPT = ('电气故障处置', '各类液压故障处置', '备用液压故障的处置', 'GPS 干扰对各系统的影响', '起飞程序职责交接与推力管理矩阵')   # 用户定为照常分表的几处（原 check_layout 范围 A）
def same_header_tables(body):
    """返回违反 R5 的条目标题列表。条目 = ### / #### 标题到下一个 ## ～ #### 标题；相邻两表表头（去标签与空白）相同、且中间段落全是「注」开头。"""
    out = []
    for m in re.finditer(r'(?ms)^#{3,4} ([^\n]*)\n(.*?)(?=^#{2,4} |\Z)', body):
        if any(len(x) > 3 and x in m.group(1) for x in R5_EXEMPT): continue
        tb = list(re.finditer(r'(?s)<table[^>]*>.*?</table>', m.group(2)))
        hd = lambda t: re.sub(r'<[^>]+>|\s', '', (re.search(r'<tr class="hdr">(.*?)</tr>', t, re.S) or [0, ''])[1])
        for a, b in zip(tb, tb[1:]):
            gap = [p.strip() for p in re.split(r'\n\s*\n', m.group(2)[a.end():b.start()]) if p.strip()]
            if hd(a.group(0)) and hd(a.group(0)) == hd(b.group(0)) and all(p.startswith('注') for p in gap):
                out.append(m.group(1).strip())
    return out

def lamp_rows(body):
    """T42（12-05 深夜，SD-296；原写 T40，与 check_struct 序号表 K-T40 撞号，改号）：判断表不写「信号灯」行。图已画灯的不重复；图里没灯的，灯图并入「QRH 状况」格开头。
    12-05 先删了 84 行、留 11 行，用户看到有的有有的没有，裁定全书一律不留。"""
    return len(LAMP_ROW.findall(body))


def check_numeric_rules(body, filename, offset=0):
    s39, s40, s41, s42 = [], [], [], []
    headings = list(re.finditer(r'^### (.+)$', body, re.M))
    for index, heading in enumerate(headings):
        end = headings[index + 1].start() if index + 1 < len(headings) else len(body)
        line = offset + body.count('\n', 0, heading.start()) + 1
        count = len(list(NOTE_LINE.finditer(body, heading.end(), end)))
        if count >= 5:
            s39.append(f'{filename}:{line}「{heading[1]}」{count} 行注')
        depth, closed, between, pair_first = 0, False, [], False
        for raw in body[heading.end():end].split('\n'):
            opens, closes = len(re.findall(r'<table\b', raw)), len(re.findall(r'</table>', raw))
            if depth == 0 and opens:
                text = [x for x in between if x.strip() and not x.strip().startswith(('<!--', '%%TABPAIR'))]
                starts_pair = any(x.strip().startswith('%%TABPAIR') for x in between)
                if closed and not text and not starts_pair and not pair_first:
                    s40.append(f'{filename}:{line}「{heading[1]}」')
                pair_first = starts_pair   # %%TABPAIR%% 后紧跟的两张表是一组，第二张不要求表题
                between = []
            depth += opens - closes
            if depth == 0 and closes:
                closed, between = True, []
            elif depth == 0 and not opens:
                between.append(raw)
    for match in re.finditer(r'(?m)^(.*)\n(?:[ \t]*\n)*<!-- callouts', body):
        prev = re.sub(r'<[^>]+>', '', match[1]).strip()
        if prev and not match[1].lstrip().startswith('<!--') and re.search(r'[：:]$', prev) and prev.rstrip('：:') not in SKELETON_LABELS:
            s41.append(f'{filename}:{offset + body.count(chr(10), 0, match.start()) + 1}「{prev[:30]}」')
    for match in re.finditer(r'注[：:]\s*补充——\s*<br', body):
        s42.append(f'{filename}:{offset + body.count(chr(10), 0, match.start()) + 1}')
    return s39, s40, s41, s42


# SD-239 / SD-240: old labels may appear at the start of a line or inside a table cell.
RETIRED_NOTE = re.compile(r'(?:公司差异|解释|出处|来源)\s*[：:]')
NAMED_MANUAL = re.compile(
    r'FCOM\s*(?:限制|用(?!于))|大纲\s*用(?!于)|QRH\s*[：:]|'
    r'(?:运行手册|SOP|FCOM|FCTM|QRH|AFM|大纲)\s*(?:的\s*)?口径|'
    r'公司手册|(?:运行手册|SOP|FCOM|FCTM|QRH|AFM)\s*(?:只写|仅写|写作|另写|写为|只要求|写(?=[「“])|为[「“])'
)
ABBR_NOTE = re.compile(r'^\s*注[：:]\s*(?:缩写[—–-]+\s*|(?=[A-Z][A-Za-z0-9/.\-]{1,14}\s*(?:——|[：:])\s*[A-Za-z]))')
ABBR_DEFINITION = re.compile(r'(?:^|[；;])\s*([A-Z][A-Z0-9 /.-]*?)\s*(?:——|[：:])')


def common_abbreviations():
    # Read the maintained W06 list to keep the checker and the rule in sync.
    from pathlib import Path
    rules = Path(__file__).resolve().parents[1] / 'prompt/checks.md'   # 2026-11-20 规则瘦身：W06 清单移到 checks.md
    w06 = next(line for line in rules.read_text(encoding='utf-8').splitlines() if '| **W06** |' in line)
    match = re.search(r'常用缩写（([^（]+)（SD-250））', w06)
    return set(match[1].removesuffix(' 等').split('、'))


def scan_editorial_markers(source, filename, common, offset=0):
    retired, named, glossary = [], [], []
    # Mask comments, keeping line numbers stable.
    source = re.sub(r'<!--.*?-->', lambda m: '\n' * m[0].count('\n'), source, flags=re.S)
    for line, raw in enumerate(source.splitlines(), offset + 1):
        text = re.sub(r'<[^>]*>', '', raw).strip()
        where = f'{filename}:{line}'
        for piece in re.split(r'<br\s*/?>|<t[dh]\b[^>]*>|[。；;]', raw, flags=re.I):
            visible = re.sub(r'<[^>]*>', '', piece).strip().lstrip('#* ').strip()
            if hit := RETIRED_NOTE.match(visible):
                retired.append(f'{where}「{hit[0]}」')
        for hit in NAMED_MANUAL.finditer(text):
            named.append(f'{where}「{hit[0]}」')
        match = ABBR_NOTE.match(text)
        if match:
            for item in ABBR_DEFINITION.findall(text[match.end():]):
                if item in common:
                    glossary.append(f'{where}「{item}」')
    return retired, named, glossary


# S21: a cell shared by the two model columns must contain only common material.
MODEL_ONLY = re.compile(
    r'【\s*737-(?:NG|8)(?=[\s】])[^】]*】|'
    r'部分\s*737-(?:NG|8)\b|\b737-(?:NG|8)\s*及', re.I
)
MODEL_ATTRIBUTE = re.compile(r'data-aircraft=["\'](737-(?:NG|8))["\']', re.I)


def scan_model_colspans(source, filename, offset=0):
    def span(attrs, name):
        match = re.search(rf'\b{name}=["\'](\d+)["\']', attrs)
        return int(match[1]) if match else 1

    hits = []
    for table in re.finditer(r'<table\b[^>]*>.*?</table>', source, re.S):
        if source.rfind('<!--', 0, table.start()) > source.rfind('-->', 0, table.start()):
            continue
        occupied = set()
        model_columns, merged = {}, []
        for index, row in enumerate(re.finditer(r'<tr\b[^>]*>.*?</tr>', table[0], re.S)):
            column = 0
            for cell in CELL.finditer(row[0]):
                while (index, column) in occupied:
                    column += 1
                tag, attrs, body = cell.groups()
                width, height = span(attrs, 'colspan'), span(attrs, 'rowspan')
                columns = range(column, column + width)
                occupied.update((index + step, col) for step in range(1, height) for col in columns)
                visible = re.sub(r'<[^>]+>', '', body)
                heading = re.sub(r'[【】\s]', '', visible).upper()
                if tag == 'th' and heading in ('737-NG', '737-8'):
                    model_columns[heading] = columns
                if width > 1:
                    location = table.start() + row.start() + cell.start()
                    merged.append((columns, attrs, visible, location))
                column += width
        if len(model_columns) != 2:
            continue
        for columns, attrs, visible, location in merged:
            if not all(set(columns).intersection(model) for model in model_columns.values()):
                continue
            marker = MODEL_ONLY.search(visible) or MODEL_ATTRIBUTE.search(attrs)
            if marker:
                line = offset + source.count('\n', 0, location) + 1
                hits.append(f'{filename}:{line}「{marker[0]}」')
    return hits


_CELL_CLASS = re.compile(r"\bclass\s*=\s*([\"'])(.*?)\1", re.S)
_CELL_LINE_BREAK = re.compile(r'<br\s*/?>|</(?:p|li)>', re.I)


def _alignment_segments(body):
    text = re.sub(r'<[^>]+>', '', _CELL_LINE_BREAK.sub('\n', body.replace('\n', ' ')))
    return [re.sub(r'[\s\u200b\u2060\u00ad]+', '', unescape(part))
            for part in text.split('\n') if re.sub(r'\s+', '', unescape(part))]


def _alignment_length(text):
    # 与 App 的短格口径一致，中文计一字宽，ASCII 计半字宽。
    return sum(0.5 if ord(ch) < 256 else 1 for ch in text)


_MODEL_HEADER = re.compile(r'737|两型|仅', re.I)
_PIN_MARKS = {'居中': 'col-center', '靠左加点': 'col-bullet'}
_PIN_BOOKS = {'两本': ('完整版', '速查'), '完整版': ('完整版',), '速查': ('速查',)}


def alignment_tables(source):
    """Yield source table positions with their logical column spans."""
    masked = re.sub(r'<!--.*?-->', lambda m: re.sub(r'[^\n]', ' ', m[0]), source, flags=re.S)
    for table in TABLE.finditer(masked):
        occupied, cells = set(), []
        for row_no, row in enumerate(TR.finditer(table[0])):
            col = 0
            for cell in CELL.finditer(row[2]):
                while (row_no, col) in occupied:
                    col += 1
                tag, attrs, body = cell.groups()
                colspan = int((re.search(r"""\bcolspan\s*=\s*["'](\d+)["']""", attrs) or [None, 1])[1])
                rowspan = int((re.search(r"""\browspan\s*=\s*["'](\d+)["']""", attrs) or [None, 1])[1])
                occupied.update((row_no + dy, col + dx) for dy in range(rowspan) for dx in range(colspan))
                classes = _CELL_CLASS.search(attrs)
                attr_start = table.start() + row.start(2) + cell.start(2)
                cells.append({
                    'row': row_no, 'col': col, 'span': colspan, 'tag': tag,
                    'segments': _alignment_segments(body), 'classes': classes[2].split() if classes else [],
                    'offset': attr_start + classes.start() if classes else attr_start + len(attrs),
                })
                col += colspan
        header_row = next((cell['row'] for cell in cells if cell['tag'] == 'th'), None)
        if header_row is not None:
            headers = [cell for cell in cells if cell['row'] == header_row and cell['tag'] == 'th']
            first_row = next((cell['row'] for cell in cells if cell['row'] > header_row and cell['tag'] == 'td'), None)
            yield {'headers': headers, 'cells': cells, 'offset': table.start(),
                   'first': [''.join(c['segments']) for c in cells if c['row'] == first_row]}


def find_alignment_pins(documents, ledger):
    """Resolve each active pin in each specified book and report unmatched or ambiguous pins."""
    tables = collections.defaultdict(list)
    for book, filename, source, offset, table in documents:
        headers = tuple(''.join(cell['segments']) for cell in table['headers'])
        tables[book].append((headers, filename, source, offset, table))
    found, problems = [], []
    for pin in ledger:
        if pin.get('停用'):
            continue
        headers = tuple(re.sub(r'\s+', '', label) for label in pin['表头'])
        label = re.sub(r'\s+', '', pin['列'])
        first = re.sub(r'\s+', '', pin.get('首行', ''))
        for book in _PIN_BOOKS[pin['书']]:
            if book == '速查' and not tables.get('速查'):   # 11-13 速查本退役（用户：App 为唯一成品）：速查源不存在时不再核速查一侧
                continue
            candidates = [entry for entry in tables[book]
                          if not first or any(first in value for value in entry[4]['first'])]
            matches = [entry for entry in candidates if entry[0] == headers]
            if not matches:
                # A table may acquire a trailing column while keeping the pinned headers.
                extended = [entry for entry in candidates if entry[0][:len(headers)] == headers]
                if len(extended) == 1:
                    matches = extended
            if len(matches) != 1:
                problems.append(f"{book}「{'｜'.join(headers)}」/「{label}」匹配 {len(matches)} 张表")
                continue
            _, filename, source, offset, table = matches[0]
            index = headers.index(label)
            cell = table['headers'][index]
            found.append((filename, source, offset, table, cell, pin))
    return found, problems


def scan_center_alignment(table, exempt):
    for header in table['headers']:
        label = ''.join(header['segments'])
        if (header['offset'] in exempt or 'col-center' not in header['classes']
                or not _MODEL_HEADER.search(label)):
            continue
        if any(_alignment_length(segment) >= 15 for cell in table['cells']
               if cell['row'] > header['row'] and cell['tag'] == 'td' and cell['span'] == 1
               and header['col'] <= cell['col'] < header['col'] + header['span']
               for segment in cell['segments']):
            yield header


def model_of(label):
    """与 build_docx.js modelOf 同口径：只含 737-NG → NG，只含 737-8 / MAX → 8，两者都有或都没有 → None。"""
    label = re.sub(r'[\s\u200b\u2060\u00ad]', '', label).upper()
    ng = bool(re.search(r'737[-‐‑–—]?NG', label))
    eight = bool(re.search(r'737[-‐‑–—]?(?:8(?![0-9])|MAX)', label))
    return None if ng == eight else ('NG' if ng else '8')


def scan_model_center(table):
    models = [(h, model_of(''.join(h['segments']))) for h in table['headers'] if h['span'] == 1]
    kinds = {m for _, m in models}
    if 'NG' in kinds and '8' in kinds:
        for header, model in models:
            if model and 'col-center' in header['classes']:
                yield header


MIX_DETAIL = []

MIX = []
def main():
    files = [f for f in glob.glob(os.path.join(SRC, '**', '*.md'), recursive=True)
             if not any(part.startswith('.') for part in os.path.relpath(f, SRC).split(os.sep))]
    if not files:
        sys.exit('未在 %s 下找到任何 .md' % SRC)

    names = {os.path.splitext(os.path.basename(f))[0] for f in files}
    ids   = collections.defaultdict(list)
    notes = 0
    note_hints = [[], [], []]
    numeric_hits = [[], [], [], []]
    common = common_abbreviations()
    editorial = [[], [], []]
    alignment_documents = []

    def collect_editorial(text, filename, offset=0):
        for bucket, hits in zip(editorial, scan_editorial_markers(text, filename, common, offset)):
            bucket.extend(hits)
        errors.extend('K-S38 两型共有格含单型内容 '+hit
                      for hit in scan_model_colspans(text, filename, offset))
        book = '速查' if filename == '速查/速查源.md' else '完整版'
        alignment_documents.extend((book, filename, text, offset, table) for table in alignment_tables(text))


    for f in sorted(files):
        t = io.open(f, encoding='utf-8').read()
        m = FM.match(t)
        if not m:
            errors.append('缺 front matter: %s' % rel(f))
            continue

        sid = None
        for ln in m.group(1).split('\n'):
            if ln.startswith('id:'):
                sid = ln.split(':', 1)[1].strip().strip('"\'')
                break
        if not sid:
            errors.append('front matter 无 id: %s' % rel(f))
            continue

        is_note = bool(re.fullmatch(r'\d+(\.\d+)?', sid))
        if is_note:
            notes += 1
            ids[sid].append(rel(f))
            # id 与文件名前缀是否一致
            base = os.path.basename(f)
            pre  = re.match(r'(\d+(?:\.\d+)?)\s', base)
            if pre and pre.group(1) != sid:
                warns.append('id(%s) 与文件名前缀(%s) 不一致: %s' % (sid, pre.group(1), rel(f)))

        body_start = m.end()
        body = t[body_start:]
        collect_editorial(body, rel(f), t[:body_start].count("\n"))
        if is_note:
            for bucket, hits in zip(note_hints, check_note_lines(body, rel(f), t[:body_start].count('\n'))):
                bucket.extend(hits)
            for bucket, hits in zip(numeric_hits, check_numeric_rules(body, rel(f), t[:body_start].count('\n'))):
                bucket.extend(hits)

        # 行首项目符号：只查正文笔记，MOC / 总目录用 markdown 列表是正常的
        if is_note:
            for m2 in BULLET.finditer(body):
                ln_no = body[:m2.start()].count('\n') + 1
                errors.append('行首项目符号 %s:%d 「%s」'
                              % (rel(f), ln_no, body[m2.start():m2.start() + 20].strip()))
            for m2 in FORBIDDEN_MARKS.finditer(body):
                ln_no = body[:m2.start()].count('\n') + 1
                errors.append('SD-48 废弃标记残留 %s:%d 「%s」'
                              % (rel(f), ln_no, m2.group(0)))

        # 标签配对
        for tag in TAGS:
            o = len(re.findall(r'<%s[ >]' % tag, body))
            c = len(re.findall(r'</%s>' % tag, body))
            if o != c:
                errors.append('<%s> 开闭不配对 (%d 开 / %d 闭): %s' % (tag, o, c, rel(f)))
        # SD-204（2026-10-17 用户）：首列一律不加点——首列表头 col-bullet、行首格 cell-bullet 报错（并列对照表 parallel 除外；生成器也会忽略）
        for tm in re.finditer(r'<table([^>]*)>(.*?)</table>', body, re.S):
            if 'parallel' in tm.group(1): continue
            hm = re.search(r'<tr class="hdr"><th([^>]*)>', tm.group(2))
            occ = set(); bad = bool(hm and re.search(r'\bcol-(bullet|left)\b', hm.group(1)))
            for ri, rr in enumerate(re.findall(r'<tr(?![^>]*class="(?:hdr|premise|note)")[^>]*>(.*?)</tr>', tm.group(2), re.S)):
                k = 0
                for a2 in re.findall(r'<td([^>]*)>', rr):
                    while (ri, k) in occ: k += 1
                    cs = int((re.search(r'colspan="(\d+)"', a2) or [0, 1])[1]); rs = int((re.search(r'rowspan="(\d+)"', a2) or [0, 1])[1])
                    if k == 0 and cs == 1 and 'cell-bullet' in a2: bad = True
                    for dr in range(rs):
                        for dc in range(cs): occ.add((ri + dr, k + dc))
                    k += cs
            if bad: errors.append('SD-204 首列加点标注 %s 「%s」' % (rel(f), re.sub(r'<[^>]+>', '', tm.group(2))[:24].strip()))
        # SD-138（2026-10-05 用户）：全书不写来源、出处行；图注不写「（来源：……）」
        for ln_no, line in enumerate(body.split('\n'), 1):
            if re.match(r'^[ \t]*(?:>[ \t]*)?(?:\*\*)?(来源|出处)[：:]', line) or '（来源：' in line:
                errors.append('SD-138 来源 / 出处 %s:%d' % (rel(f), ln_no))
            # SD-213（2026-10-20 用户第 87 条「条目标题后的星标两本一并去掉」）：标题不再标 {★} / {★★}
            if re.match(r'^#{1,4}\s.*\{★+\}\s*$', line):
                errors.append('SD-213 标题带星级标记 %s:%d' % (rel(f), ln_no))
            # SD-212（2026-10-20 用户「图注里的手册出处都去掉，按『引用只写名字』的原则统一处理」）：图注不写手册出处与「依据……」
            cm = re.match(r'%%FIG(?:SIDE|RIGHT)?%%[^|]*\|([^|]*)', line)
            if cm and re.search(r'(?:FCOM|FCTM|AFM|QRH) [\d.]+|AC-\d+-\d+ 图|技术提示汇总|依据', cm.group(1)):
                errors.append('SD-212 图注写了手册出处 %s:%d「%s」' % (rel(f), ln_no, cm.group(1).strip()[:40]))
        # S30（K-S30，第六轮 11-11）：正文不加「待核」类标注——手册查不到的是培训资料，不删、不标注；可疑的进存疑清单（红线 1、2）
        for ln_no, line in enumerate(body.split('\n'), 1):
            if re.search(r'手册未检到|未检到|待核|存疑清单', line) and not line.lstrip().startswith('<!--'):
                errors.append('K-S30 正文有「待核」类标注 %s:%d「%s」' % (rel(f), ln_no, line.strip()[:40]))
        # S31（K-S31，第六轮 11-11）：一节只有一个「# 节号　节名」标题——多出的 # 行会被 build_docx 当书名，封面变成节名（5.7 重复标题，Obsidian 自动备份带入）
        h1 = [n for n, line in enumerate(body.split('\n'), 1) if re.match(r'^#\s', line)]
        if len(h1) > 1:
            errors.append('K-S31 一节有 %d 个 # 标题 %s:%s' % (len(h1), rel(f), '、'.join(map(str, h1))))
        # SD-140（2026-10-05 用户）：全书不写「详见」——「本身目录和前面的序号都会改变」
        for ln_no, line in enumerate(body.split('\n'), 1):
            if '详见' in line and not line.lstrip().startswith('<!--'):
                errors.append('SD-140 详见 %s:%d' % (rel(f), ln_no))
        # 2026-10-07 P1-L023/L036：补「见 A 块」「见下方 / 上方」「按上述」
        # SD-137（2026-10-04 用户）：表格内不出现交叉引用（见 x.y / 第 N 条 / 见 A-1 / 见上表 等），需要的写进表后「注：……——详见 x.y」；节首不写「本节为……」导语
        intbl = False
        for ln_no, ln in enumerate(t.split('\n'), 1):
            if '<table' in ln: intbl = True
            if intbl and not ln.startswith('<!--') and 'class="note"' not in ln:
                plain = re.sub(r'<[^>]+>', '', ln)
                m = re.search(r'(?:详见|参见|另见|(?<![可显明预少罕所常意])见)\s*(?:\[\[|\d\.\d{1,2}|第\s*\d+\s*条|[A-H]-\d+|[A-H]\s*块|上表|下表|上行|下行|上方|下方|本节)', plain) or re.search(r'(?:按|同)\s*第\s*\d+\s*条|按上述|同上述', plain)
                if m:
                    errors.append('SD-137 表格内交叉引用 %s:%d 「%s」' % (rel(f), ln_no, plain[max(0, m.start() - 15):m.end() + 10].strip()))
            if '</table>' in ln: intbl = False
            if re.match(r'^(?:<strong>)?本节(?:为|是|只|按)', ln):
                errors.append('SD-137 节首说明性导语 %s:%d' % (rel(f), ln_no))

        # 表格列数一致性：build_docx.js 只按首行算 nCols，首行写错会静默毁掉整表列宽
        # 按 <table>…</table> 切分，与 build_docx.js 界定表格的方式一致；
        # 不按空行切，否则表内出现空行会被拆成两个假表而误报
        for mt in TABLE.finditer(body):
            w = table_widths(mt.group(0))
            if len(w) < 2:
                continue
            if w[0] != max(w):
                ln_no = body[:mt.start()].count('\n') + 1
                errors.append('表格首行列宽 %d，表内最大 %d（nCols 会被算成 %d）: %s:%d'
                              % (w[0], max(w), w[0], rel(f), ln_no))
            # K-S43（2026-11-22 用户看 1.4 第 14 条复飞表）：计入 rowspan 占位后，每行实占列数须相同；
            # 少一格的行在 App 里会右侧缺格、跨列错位
            occ = table_occupancy(mt.group(0))
            if len(set(occ)) > 1:
                ln_no = body[:mt.start()].count('\n') + 1
                bad = [i + 1 for i, x in enumerate(occ) if x != max(occ)]
                errors.append('K-S43 表格各行实占列数不一致（含 rowspan 占位），第 %s 行少于 %d 列: %s:%d'
                              % ('、'.join(map(str, bad[:5])), max(occ), rel(f), ln_no))

        # SD-170：提示级；同格/完整多行段落，保留准确全文行号供私有进度表。
        for hit in find_type_mixtures(body):
            line = t[:body_start].count('\n') + hit['line']
            previous = list(re.finditer(r'(?m)^### (\d+)\.', body[:hit['offset']]))
            key = sid + ' ' + previous[-1].group(1) if previous and sid else ''
            MIX_DETAIL.append({**hit, 'file': rel(f), 'section': sid or '', 'key': key, 'line': line})
            MIX.append('%s:%d「%s」' % (rel(f), line, hit['fragment']))

        # 2026-10-10 用户（速查第 35 页 LE FLAPS TRANSIT 表）：对比表首列必须是「项目」，表头第一格就是机型名会被当成标签列排窄加粗
        for mh in re.finditer(r'<table\b[^>]*>\s*(?:<tr class="premise">.*?</tr>\s*)?<tr class="hdr">\s*<th[^>]*>(.*?)</th>', body, re.S):
            if re.match(r'\s*(?:<[^>]+>)*\s*737', mh.group(1)):
                errors.append('对比表缺项目列（表头首格是机型名）%s:%d' % (rel(f), body[:mh.start()].count('\n') + 1))

        # 双链
        for m2 in WIKI.finditer(body):
            tgt = m2.group(1).strip()
            if tgt not in names:
                errors.append('断链 %s -> [[%s]]' % (rel(f), tgt))

    for sid, fs in sorted(ids.items()):
        if len(fs) > 1:
            errors.append('id 重复 %s: %s' % (sid, ' / '.join(fs)))

    mani = os.path.join(SRC, 'MANIFEST.txt')
    if os.path.exists(mani):
        n = len([l for l in io.open(mani, encoding='utf-8') if re.match(r'^\d', l)])
        if n != notes:
            warns.append('MANIFEST 条目 %d 与实际笔记 %d 不符' % (n, notes))
    else:
        warns.append('未找到 MANIFEST.txt')

    qsrc = os.path.join(os.path.dirname(os.path.abspath(SRC.rstrip('/'))), '速查', '速查源.md')   # 2026-10-09 用户：速查也按 SD-170 查（此前漏查）
    if os.path.exists(qsrc):
        qt = io.open(qsrc, encoding='utf-8').read()
        collect_editorial(qt, '速查/速查源.md')
        for bucket, hits in zip(note_hints, check_note_lines(qt, '速查/速查源.md')):
            bucket.extend(hits)
        for mh in re.finditer(r'<table\b[^>]*>\s*(?:<tr class="premise">.*?</tr>\s*)?<tr class="hdr">\s*<th[^>]*>(.*?)</th>', qt, re.S):
            if re.match(r'\s*(?:<[^>]+>)*\s*737', mh.group(1)):
                errors.append('对比表缺项目列（表头首格是机型名）速查/速查源.md:%d' % (qt[:mh.start()].count('\n') + 1))
        for seg in re.findall(r'<td\b[^>]*>.*?</td>', qt, re.S) + [l for l in re.sub(r'<table\b.*?</table>', '', qt, flags=re.S).split('\n') if not l.startswith(('<!--', '#'))]:
            if '【737-NG' in seg and '【737-8' in seg:
                MIX.append('速查/速查源.md:%d「%s」' % (qt[:qt.find(seg)].count('\n') + 1, re.sub(r'<[^>]+>|\s+', '', seg)[:24]))
    ledger_path = os.path.join(os.path.dirname(SRC), '用户点名排版台账.json')
    ledger = []
    if os.path.isfile(ledger_path):
        with open(ledger_path, encoding='utf-8') as ledger_file:
            ledger = json.load(ledger_file)
    pins, pin_problems = find_alignment_pins(alignment_documents, ledger)
    errors.extend('K-USERPIN ' + problem for problem in pin_problems)
    exempt = collections.defaultdict(set)
    for filename, source, offset, _, cell, pin in pins:
        exempt[filename].add(cell['offset'])
        mark = _PIN_MARKS[pin['要求']]
        if mark not in cell['classes']:
            line = offset + source.count('\n', 0, cell['offset']) + 1
            errors.append(f"K-USERPIN {filename}:{line}「{pin['列']}」缺少 {mark}")
    for _, filename, source, offset, table in alignment_documents:
        for cell in scan_center_alignment(table, exempt[filename]):
            line = offset + source.count('\n', 0, cell['offset']) + 1
            errors.append(f"K-S36 {filename}:{line} 机型长句列标了 col-center")   # 11-19 并入 K-S36（原借用 K-S22 号）
    # 规则号 S36。K-S36（SD-255，2026-11-19 用户，1.7 第 2 条：「两型对比都是靠左前面加小圆点，两型共有则居中」）：
    # 表头同时有 737-NG、737-8 列的两型对比表，两型列（含「仅 737-NG / 仅 737-8」，与 build_docx modelOf 同口径；「两型相同」不算）表头不得标 col-center
    for _, filename, source, offset, table in alignment_documents:
        for cell in scan_model_center(table):
            line = offset + source.count('\n', 0, cell['offset']) + 1
            errors.append(f"K-S36 {filename}:{line} 两型对比表的两型列「{''.join(cell['segments'])}」标了 col-center（两型列一律靠左加点，SD-255）")

    # SD-196：速查主题 JSON 的 order / see / exclude / short 引用必须能前缀匹配到某条速查标题（失效引用曾掩盖条目被删）
    _qj = os.path.join(os.path.dirname(os.path.abspath(SRC.rstrip('/'))), '速查', '速查按主题查.json')
    if os.path.exists(qsrc) and os.path.exists(_qj):
        _T = [l[4:].strip() for l in qt.split('\n') if l.startswith('### ')]
        _q = json.load(io.open(_qj, encoding='utf-8'))
        _refs = [('short', k) for k in _q.get('short', {})] + [('%s.%s' % (th.get('theme'), k), x) for d in _q.get('dims', []) for th in d.get('themes', []) for k in ('order', 'see', 'exclude') for x in th.get(k, [])]
        for _w, _x in _refs:
            if not any(y.startswith(_x) for y in _T):
                errors.append('速查主题 JSON 失效引用（%s）「%s」：没有以此开头的速查条目（SD-196）' % (_w, _x))
    # ---- SD-209（2026-10-19 整体优化方案批 1）：S6 速查同名、S7 相对上一基线的丢失 / 重复、S8 节粒度、T36 标题规范、T37 速查顺序、L6 插图 ----
    ROOT = os.path.dirname(os.path.abspath(SRC.rstrip('/')))
    if os.path.exists(qsrc):
        import collections as _co   # subprocess 用模块级的（11-16：函数内重复 import 让前面的 S10 报 UnboundLocalError 被吞，S10 从未生效）
        _ents = [(m.group(1).strip(), m.group(2), m.group(3)) for m in re.finditer(r'(?ms)^### (.+?)\n(<!-- 详见.*?-->\n)?(.*?)(?=^### |^## |^%%PART%%|\Z)', qt)]
        for _t, _n in _co.Counter(e[0] for e in _ents).items():
            if _n > 1: errors.append('S6 速查同名条目「%s」×%d' % (_t, _n))
        # K-T39（SD-209 批 3 Q08）：速查每条第一行「%%KEY%% 要点」，宽度 ≤ 30 字（半角算半字）
        for _t, _, _b in _ents:
            _f = next((x for x in _b.split('\n') if x.strip()), '')
            if not _f.startswith('%%KEY%%'): errors.append('T39 速查条目「%s」缺「要点」行（Q08）' % _t); continue
            _k = _f[7:].strip().replace(' ', '')
            if sum(0.5 if ord(c) < 128 else 1 for c in _k) > 30: errors.append('T39 速查条目「%s」要点超过 30 字（Q08）' % _t)
        # S7：相对上一个 baseline/* 标签，速查每条原有表行是否还在；同条目内块与块重复
        _P = lambda x: re.sub(r'[^\w]', '', re.sub(r'<[^>]+>', '', re.sub(r'<!--.*?-->', '', x, flags=re.S)))
        try:
            _tags = subprocess.run(['git', '-C', ROOT, 'tag', '-l', 'baseline/*'], capture_output=True, text=True).stdout.split()
            _base = sorted(_tags)[-1] if _tags else ''
            _old = subprocess.run(['git', '-C', ROOT, 'show', '%s:速查/速查源.md' % _base], capture_output=True, text=True).stdout if _base else ''
        except Exception: _old = ''
        if _old and not os.environ.get('SRC_NO_S7'):
            _nn = _P(qt); _NS = set(_nn[i:i + 4] for i in range(len(_nn) - 3))
            def _rc(x):
                x = _P(x); sh = [x[i:i + 4] for i in range(len(x) - 3)]
                return sum(1 for y in sh if y in _NS) / max(1, len(sh))
            _lost = 0
            try: _DEL = set(json.load(open(os.path.join(ROOT, '速查删行台账.json'), encoding='utf-8')).get('行', {}))
            except (OSError, ValueError): _DEL = set()
            for m in re.finditer(r'(?ms)^### (.+?)\n(.*?)(?=^### |^## |^%%PART%%|\Z)', _old):
                for r in re.findall(r'<tr.*?</tr>', m.group(2), re.S):
                    if len(_P(r)) >= 8 and _rc(r) < 0.6 and _P(r)[:30] not in _DEL:   # 2026-10-21：《速查删行台账.json》登记的已确认删除不报
                        _lost += 1
                        if _lost <= 20: errors.append('S7 速查「%s」原有表行在新文件里找不到（相对 %s）：「%s」' % (m.group(1)[:20], _base, _P(r)[:30]))
            if _lost > 20: errors.append('S7 …共 %d 行' % _lost)
        for _t, _, _b in _ents:
            _blocks = re.findall(r'<table.*?</table>', _b, re.S) + [l for l in re.sub(r'<table.*?</table>', '', _b, flags=re.S).split('\n') if len(_P(l)) >= 10 and not l.startswith('%%KEY%%')]   # 要点行是全条摘要，不算重复块
            _sh = [set(_P(x)[i:i + 4] for i in range(len(_P(x)) - 3)) for x in _blocks]
            for i in range(len(_blocks)):
                for j in range(len(_blocks)):
                    if i != j and _sh[i] and len(_sh[i]) <= len(_sh[j]) and len(_sh[i] & _sh[j]) / len(_sh[i]) >= 0.8 and len(_P(_blocks[i])) >= 30:
                        errors.append('S7 速查「%s」块内重复：「%s…」与「%s…」' % (_t[:20], _P(_blocks[i])[:16], _P(_blocks[j])[:16])); break
        # T36 标题规范（W05 H6）：vs / 破折号 / 问号 / 末尾标点
        for _t, _, _ in _ents:
            if re.search(r'\svs\s|——|？|\?|[。；，]$', _t): errors.append('T36 速查标题「%s」含 vs / 破折号 / 问号 / 末尾标点（W05）' % _t)
        # T37 速查同一绑定节的条目按正文条目号排（提示）
        # 2026-10-19 批 3：只比同一「## 主题」内、绑定同一节的条目；绑 ≥ 3 条的汇总条目（限制总表、差异汇编、要点）不比
        _seq = {}
        for _m in re.finditer(r'(?ms)^## (.+?)\n(.*?)(?=^## |^%%PART%%|\Z)', qt):
            for _t, _bind, _ in [(m.group(1).strip(), m.group(2), '') for m in re.finditer(r'(?ms)^### (.+?)\n(<!-- 详见.*?-->\n)?', _m.group(2))]:
                _bs = re.findall(r'\|(\d+\.\d+) 第 (\d+) 条\]\]', _bind or '')
                if not _bs or len(_bs) >= 3: continue
                _seq.setdefault('%s·%s' % (_m.group(1).strip(), _bs[0][0]), []).append((int(_bs[0][1]), _t))
        _bad = [(k, v) for k, v in _seq.items() if len(v) >= 3 and any(v[i][0] > v[i + 1][0] for i in range(len(v) - 1))]
        if _bad: warns.append('T37 速查条目未按正文条目号排（N1）：%s' % '；'.join('%s（%s）' % (k, ' → '.join(str(x[0]) for x in v)) for k, v in _bad[:12]))
    if not os.path.isdir(os.path.join(SRC, '3 运行规范')): errors.append('S4 第三章文件夹应为 notes_src/3 运行规范/（2026-10-25 用户改名；12-05 从 check_layout 移来）')
    # S8 节粒度（N2：5～25 条）；T36 完整版标题；L6 插图文件与图注
    for f in files:
        b = os.path.basename(f)
        if not re.match(r'[1-6]\.\d+ ', b): continue
        t = io.open(f, encoding='utf-8').read()
        n = len(re.findall(r'(?m)^### \d+\. ', t))
        if n and (n < 5 or (n > 25 and not b.startswith('1.'))) and not b.startswith(('4.', '5.', '6.')): warns.append('S8 %s 共 %d 条（N2：一节 5～25 条；第四、五章按专题分节，不计）' % (b[:-3], n))
        for m in re.finditer(r'(?m)^### \d+\. (.+?)(?:\s*\{★+\})?$', t):
            if re.search(r'\svs\s|——|？|\?|[。；，]$', m.group(1)): errors.append('T36 %s 标题「%s」含 vs / 破折号 / 问号 / 末尾标点（W05）' % (b[:-3], m.group(1)))
        for m in re.finditer(r'(?m)^%%FIG(?:SIDE|RIGHT)?%% ([^|\n]+?)\s*\|\s*([^|\n]*?)\s*(?:\||$)', t):
            fp = os.path.join(SRC, m.group(1).strip())
            if not os.path.exists(fp): errors.append('L6 %s 插图文件不存在：%s' % (b[:-3], m.group(1).strip()))
            if not m.group(2).strip(): errors.append('L6 %s 插图缺图注：%s' % (b[:-3], m.group(1).strip()))
        for _mi in missing_inline_images(t, SRC): errors.append('L6 %s 表内图文件不存在：%s' % (b[:-3], _mi))
        if lamp_rows(t): errors.append('T42 %s 判断表有「信号灯」行 %d 处——灯图并入「QRH 状况」格开头或交给检查单图（SD-296）' % (b[:-3], lamp_rows(t)))
        for _r5 in same_header_tables(t): errors.append('R5 %s「%s」有两张同表头的表、中间只隔注——合成一张、注移到表下（SD-154）' % (b[:-3], _r5[:24]))
    # W13 手册用语（SD-177 / 215，2026-10-21 方案 A2）：私有库《手册用语表.json》里的禁用说法，两本去标签后逐字查（建议级）
    _wf = os.path.join(os.path.dirname(os.path.abspath(SRC.rstrip('/'))), '手册用语表.json')
    if os.path.exists(_wf):
        _ban = [(x['禁用'], x['改用']) for x in json.load(io.open(_wf, encoding='utf-8')).get('条目', [])]
        _qf = os.path.join(os.path.dirname(os.path.abspath(SRC.rstrip('/'))), '速查', '速查源.md')
        for f in list(files) + ([_qf] if os.path.exists(_qf) else []):
            for _i, _ln in enumerate(io.open(f, encoding='utf-8'), 1):
                _p = re.sub(r'<[^>]+>', '', _ln)
                for _b, _r in _ban:
                    if _b in _p: warns.append('W13 %s:%d 用了手册没有的说法「%s」——改用「%s」（手册用语表）' % (os.path.basename(f)[:-3], _i, _b, _r))
    # S9 主题挂靠（2026-10-19 1019R4 起；2026-10-23 SD-233 改为「速查目录」）：完整版每条正文在速查目录里恰好作为直接项出现一次
    #   ——由 qr_directory.py 自检（速查源绑定 + EXTRA / 第五章规则），漏挂即报错
    import subprocess as _sp, tempfile as _tf
    _r = _sp.run([sys.executable, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'qr_directory.py'), '--repo', os.path.dirname(os.path.abspath(SRC.rstrip('/'))),
                  '--out', os.path.join(_tf.mkdtemp(), 'd.json')], capture_output=True, text=True)
    if _r.returncode: errors.append('S9 ' + ((_r.stderr or _r.stdout).strip().splitlines() or ['速查目录生成失败'])[-1])
    # S10 引用的图都已入库（2026-10-21：figures/nd/ 10 张 ND 符号图被 .gitignore 的 *.png 挡掉，bundle 与 GitHub 备份缺图，换机 / 噜噜重建会失败；10-14 同类问题第二次出现）
    _root = os.path.dirname(os.path.abspath(SRC.rstrip('/')))
    try:
        _trk = set(subprocess.run(['git', '-C', _root, 'ls-files', '-z'], capture_output=True, text=True).stdout.split('\0'))
    except Exception:
        _trk = None
    if _trk and len(_trk) > 1:
        _refs = set()
        for f in files + [os.path.join(_root, '速查', '速查源.md')]:
            if os.path.exists(f):
                _tx = io.open(f, encoding='utf-8').read(); _refs |= {'notes_src/' + m for m in re.findall(r'figures/[^\s|)\]"\'<>]+\.(?:png|jpe?g|svg)', _tx) + INLINE_IMG.findall(_tx)}   # 12-05：src="…" 里的文件名可带空格，整串取
        _un = sorted(r for r in _refs if r not in _trk)
        if _un: errors.append('S10 %d 张引用的图没有入库（git add -f，并检查 .gitignore 是否挡掉了子目录）：%s' % (len(_un), '、'.join(_un[:10])))
    # S11 公司名不进成品（2026-10-22 用户：「整个笔记中不要出现××等信息，不同标准可用遵照公司实际要求」（××为公司简称；名单只放私有库《成品禁用词.json》，公开库不写））：
    # 航空公司名称 / 简称、航班号、无线电呼号写成「公司」「合格证持有人」「（航班呼号）」或「遵照公司实际要求」。
    # 2026-10-24：词表（正则）只放私有库根目录《成品禁用词.json》——公开工具链不写公司名（推送泄漏扫描）；词表缺失或读不了报错，不悄悄放过
    _ban = []
    _banf = os.path.join(os.path.dirname(os.path.abspath(SRC.rstrip('/'))), '成品禁用词.json')
    try: _ban = json.load(io.open(_banf, encoding='utf-8'))
    except (OSError, ValueError) as _e: errors.append('S11 读不到私有库《成品禁用词.json》（%s）——公司名检查没做，不算通过' % _e)
    _hit = []
    for f in files + ([os.path.join(os.path.dirname(os.path.abspath(SRC.rstrip('/'))), '速查', '速查源.md')] if os.environ.get('BUILD_QR') else []):   # 旧速查源只在出速查版时查（SD-240）
        if not os.path.exists(f): continue
        _fm = False
        for i, l in enumerate(io.open(f, encoding='utf-8'), 1):
            if i == 1 and l.strip() == '---': _fm = True; continue
            if _fm:   # 文件头只查进成品的字段（章首简介 blurb、节名 title_cn），source 等不进成品、不查
                _fm = l.strip() != '---'
                if not re.match(r'\s*(blurb|title_cn)\s*:', l): continue
            for p in _ban:
                if re.search(p, l): _hit.append('%s:%d「%s」' % (os.path.basename(f), i, re.search(p, l).group(0)))
    if _hit: errors.append('S11 成品里出现公司名 / 公司化描述 / 内部机构文号 %d 处（SD-240：公司规定写「部分航空公司规定」，各家不同写「按航空公司规定」，规章责任主体写「合格证持有人」，通话写「（航班呼号）」）：%s' % (len(_hit), '、'.join(_hit[:8])))
    # S12 不写具体机号（SD-247，2026-11-05 用户：「所有的笔记中也不要出现具体的机号」「不要写部分机号」）：
    # 注册号（B-1234 / B-206M）与「机号」一词都报错；notes_src 与速查源都查（速查源去机号是 SD-242 只读的一次性例外）
    _reg = re.compile(r'B-\d{3}[0-9A-Z]|机号')
    _rh = []
    for f in files + [os.path.join(os.path.dirname(os.path.abspath(SRC.rstrip('/'))), '速查', '速查源.md')]:
        if not os.path.exists(f): continue
        _fm = False
        for i, l in enumerate(io.open(f, encoding='utf-8'), 1):
            if i == 1 and l.strip() == '---': _fm = True; continue
            if _fm:
                _fm = l.strip() != '---'
                if not re.match(r'\s*(blurb|title_cn)\s*:', l): continue
            for m in _reg.finditer(l): _rh.append('%s:%d「%s」' % (os.path.basename(f), i, m.group(0)))
    if _rh: errors.append('S12 成品里出现具体机号或「机号」一词 %d 处（SD-247：写「部分 737-NG 飞机」「部分 737-8 飞机」，数值不同的几组都保留、只换标签）：%s' % (len(_rh), '、'.join(_rh[:8])))
    # S13 成品不写审核口吻（SD-248，2026-11-05 用户：「按你的建议做提速」）：校对理由写进卡片和台账，不进正文
    _voice = re.compile(r'不能写成|不套用|本次所核|通用许可|推定|不把持续|不要把这一分支|本卡|未获原页|原页没有')
    _vh = []
    for f in files:
        for i, l in enumerate(io.open(f, encoding='utf-8'), 1):
            for m in _voice.finditer(l): _vh.append('%s:%d「%s」' % (os.path.basename(f), i, m.group(0)))
    if _vh: errors.append('S13 成品里出现审核口吻 %d 处（SD-248：校对理由写进知识点卡和台账，正文只写手册内容）：%s' % (len(_vh), '、'.join(_vh[:8])))
    # S14 两型对比表逐字相同未合并（B13，SD-248）：表头含 737-NG 与 737-8 的表，同一行两列内容逐字相同（「—」除外）应写成跨两列的共有格
    _ih = []
    for f in files:
        _s = io.open(f, encoding='utf-8').read()
        for _tm in re.finditer(r'<table[^>]*>(.*?)</table>', _s, re.S):
            _ng = _e8 = None; _grid = set()
            for _ri, (_attr, _r) in enumerate(re.findall(r'<tr([^>]*)>(.*?)</tr>', _tm.group(1), re.S)):
                _cells = re.findall(r'<t[hd]([^>]*)>(.*?)</t[hd]>', _r, re.S)
                if 'hdr' in _attr:
                    _nm = [re.sub(r'<[^>]+>|[【】\s]', '', c[1]) for c in _cells]
                    if '737-NG' in _nm and '737-8' in _nm: _ng, _e8 = _nm.index('737-NG'), _nm.index('737-8')
                    continue
                if _ng is None: continue
                _col = 0; _pos = {}
                for _a, _t in _cells:
                    while (_ri, _col) in _grid: _col += 1
                    _cs = int((re.search(r'colspan="(\d+)"', _a) or [0, 1])[1]); _rs = int((re.search(r'rowspan="(\d+)"', _a) or [0, 1])[1])
                    for _k in range(1, _rs):
                        for _c in range(_col, _col + _cs): _grid.add((_ri + _k, _c))
                    if _cs == 1: _pos[_col] = _t
                    _col += _cs
                _x, _y = _pos.get(_ng), _pos.get(_e8)
                if _x is not None and _y is not None and _x.strip() and _x.strip() not in ('—', '-', '–') and _x.strip() == _y.strip():
                    _ih.append('%s:%d「%s」' % (os.path.basename(f), _s[:_tm.start()].count('\n') + 1, re.sub(r'<[^>]+>', '', _x)[:20]))
    if _ih: errors.append('S14 两型对比表逐字相同未合并 %d 处（B13 / SD-248：写成 colspan="2" data-aircraft="both" 的共有格）：%s' % (len(_ih), '、'.join(_ih[:8])))
    # 约定保留（私有库根目录《两型混写保留.json》，2026-10-09）：按「文件 + 去标签前 24 字」匹配，只计数不列为待处理
    keepf = os.path.join(os.path.dirname(os.path.abspath(SRC.rstrip('/'))), '两型混写保留.json')
    keep = set()
    if os.path.exists(keepf):
        keep = {(x['文件'], x['片段']) for x in json.load(io.open(keepf, encoding='utf-8')).get('条目', [])}
    kept = [x for x in MIX if (x.split(':')[0], x[x.find('「') + 1:-1]) in keep]
    MIX[:] = [x for x in MIX if x not in kept]
    if MIX:
        warns.append('两型混写 %d 处（SD-170：两型共有的知识点改成对比表；SRC_MIX=1 列出明细）' % len(MIX))
        if os.environ.get('SRC_MIX'):
            warns.extend('  两型混写 ' + x for x in MIX)
    if kept:
        print('  两型混写约定保留 %d 处（两型混写保留.json）' % len(kept))
    if '--mix-report' in sys.argv:
        target = _arg('--mix-report', '')
        counts = collections.Counter(x['section'] for x in MIX_DETAIL)
        data = {'scope': 'current notes_src only', 'level': 'warning',
                'count': len(MIX_DETAIL), 'sections': dict(sorted(counts.items())),
                'locations': [{**x, 'agreedKeep': (x['file'], x['fragment']) in keep} for x in MIX_DETAIL]}
        with io.open(target, 'w', encoding='utf-8') as h:
            json.dump(data, h, ensure_ascii=False, indent=2)
            h.write('\n')
    # S18 applies to retired labels regardless of their source container.
    errors.extend('K-S18 停用标签 '+hit for hit in editorial[0])
    for label, hits in zip(('S19 点名手册', 'S20 W06 常用缩写注'), editorial[1:]):
        for hit in hits:
            print(f'  提示  K-{label} {hit}')
    # K-S21（N7，用户 2026-11-09；第五轮 11-10 改为按规则判、不按条号豁免——条号会随改号变）：
    #   带 QRH 检查单图或旁注受管块的条目 → 新骨架须齐（判断与决策参考 / 检查单与重要项目说明 / 相关故障）；
    #   有旧式「现象：」的条目 → 旧四段须齐；其余（判断方法、机动、技术、按阶段流程、记忆项目汇总）为方法条，只计数。
    s21 = []; s21_method = 0
    # N7：以下三张检查单均无转阅。按两型 QRH 原页确认，也无应直链的相关检查单。
    no_related = {
        ('5.4', '紧急定位发射机（ELT）'),  # NG 1.4；737-8 1.4
        ('5.8', '无线电持续发射（麦克风电门卡死）'),  # NG 5.1；737-8 5.1
        ('5.13', '飞行记录器断开'),  # NG 10.22；737-8 10.19
    }
    for f in sorted(glob.glob(os.path.join(SRC, '5 故障处置', '5.*.md'))):
        sec = os.path.basename(f).split(' ')[0]
        # （记忆项目汇总节改号为 5.21，已不在下面的故障类节范围里）
        if not (3 <= int(sec.split('.')[1]) <= 18 or sec == '5.23'): continue   # 11-19 第五章按 QRH 章分节（SD-259）：故障类节 = 5.3～5.18（QRH 第 0～15 章）与 5.23（地面发动机火警与撤离）
        parts = re.split(r'\n### (\d+)\. ', io.open(f, encoding='utf-8').read())
        for k in range(1, len(parts), 2):
            body = parts[k + 1]
            qrh = '<!-- callouts:' in body or '检查单与要点' in body
            if qrh or re.search(r'(?m)^判断与决策参考：\s*$', body):
                need = (('判断与决策参考', re.search(r'(?m)^判断与决策参考：\s*$', body)), ('检查单与重要项目说明', (not qrh) or re.search(r'(?m)^检查单与重要项目说明：\s*$', body)), ('相关故障', '注：相关故障——' in body))
                miss = [n for n, ok in need if not ok]
                if '%s.%s' % (sec, parts[k]) in ('5.3.4', '5.3.5'): miss = [n for n in miss if n != '相关故障']   # 11-16：两型 QRH 均无转阅、无关联检查单（N7 例外，不硬填）
                title = body.splitlines()[0].strip()
                if (sec, title) in no_related:
                    miss = [n for n in miss if n != '相关故障']
                if miss: s21.append('%s.%s（新骨架）缺%s' % (sec, parts[k], '、'.join(miss)))
            elif re.search(r'(?m)^现象(与处置)?：\s*$', body):
                summ = '现象与处置：' in body
                miss = [n for n, ok in (('处置思路', summ or re.search(r'(?m)^处置思路：\s*$', body)), ('要点', '注：要点——' in body), ('相关故障', '注：相关故障——' in body)) if not ok]
                if miss: s21.append('%s.%s 缺%s' % (sec, parts[k], '、'.join(miss)))
            else:
                s21_method += 1
    if s21 or not QUIET:
        print(f'  提示  K-S21 故障条目骨架 {len(s21)} 条未完成（方法条 {s21_method} 条不套骨架）' + ('：' + '、'.join(s21[:8]) + ('…' if len(s21) > 8 else '') if s21 else ''))
    # K-S22 / K-S23（11-19 第六章完全融合进前五章后替换，SD-258；原 K-S22「第五章差异表与 6.2 逐字一致」、K-S23「第一章节末差异条与 6.1 逐字一致」随第六章取消）：
    #   K-S22（错误）：全书不得再有第六章文件、6.x 条目链接或「6.x 第 N 条」；第五章不得有旧式「注：两型检查单差异——」大段注（原 K-S22 附带的检查，保留）；
    #           5.1 必须有「多张检查单共有的两型差异」条（共有差异的唯一落点），它列出的检查单《…》在第五章都要有同名条目（找不到的列为警告，逐张看）；
    #   K-S23（错误）：第一章不得再出现「〈系统〉两型差异」节末条（防回加，用户 11-19「第一章节末重复的两型差异全部删掉」）
    s22, s22w, s23 = [], [], []
    if glob.glob(os.path.join(SRC, '6 *')): s22.append('notes_src 下还有第六章目录')
    def _strip_comments(text):
        text = re.sub(r'<!--.*?-->', lambda m: '\n' * m.group(0).count('\n'), text, flags=re.S)
        return re.sub(r'<!--.*\Z', lambda m: '\n' * m.group(0).count('\n'), text, flags=re.S)
    ch5_titles = []
    all_entries = {}
    for f in sorted(glob.glob(os.path.join(SRC, '[1-5] *', '*.md'))):
        _t = io.open(f, encoding='utf-8').read(); _b = os.path.basename(f)
        _sec = _b.split(' ')[0]
        _t_live = _strip_comments(_t)
        for _m in re.finditer(r'(?<![\d.])6\.[1-4] 第 \d+ 条|\[\[6\.[1-4] ', _t):
            s22.append('%s 指向第六章：「%s」' % (_sec, _m.group(0)))
        for _em in re.finditer(r'(?ms)^### (\d+)\.[ 　]+([^\n]+)\n(.*?)(?=^### |\Z)', _t_live):
            all_entries['%s %s' % (_sec, _em.group(1))] = (_em.group(2).strip(), _em.group(3))
        if _b.startswith('5.'):
            ch5_titles += re.findall(r'(?m)^### \d+\. (.+)$', _t_live)
            if '注：两型检查单差异——' in _t:
                s22.append('%s 仍有旧式「注：两型检查单差异——」大段注（应改为表格）' % _sec)
        if _b.startswith('1.'):
            for _m in re.finditer(r'(?m)^### (\d+)\. (.*两型差异)\s*$', _t):
                s23.append('%s 第 %s 条「%s」' % (_sec, _m.group(1), _m.group(2)))
    _p51 = glob.glob(os.path.join(SRC, '5 故障处置', '5.1 *.md'))
    _t51 = _strip_comments(io.open(_p51[0], encoding='utf-8').read()) if _p51 else ''
    _share = re.search(r'(?ms)^### \d+\. 多张检查单共有的两型差异\s*\n(.*?)(?=^### |\Z)', _t51)
    if not _share: s22.append('5.1 没有「多张检查单共有的两型差异」条')
    else:
        _ck = lambda x: re.sub(r'【[^】]*】|[（(][^）)]*[）)]|\s|[–—-]', '', x).upper()
        _have = {_ck(t) for t in ch5_titles} | {re.sub(r'[\s（）()【】–—-]', '', t).upper() for t in ch5_titles}
        _share_live = _share.group(1)
        _linked = {}
        for _am in re.finditer(r'<a\b[^>]*\bhref=["\']([^"\']+)["\'][^>]*>((?:(?!</?a\b).)*?)</a>', _share_live, flags=re.S | re.I):
            _href, _inner = _am.group(1).strip(), re.sub(r'<[^>]+>', '', _am.group(2))
            for _ln in re.findall(r'《([^》]+)》', _inner):
                _linked.setdefault(_ln, []).append(_href)

        def _s22_link_ok(name, href):
            _hm = re.fullmatch(r'(\d+\.\d+)\s*第\s*(\d+)\s*条', href)
            if not _hm:
                return False
            _ek = '%s %s' % (_hm.group(1), _hm.group(2))
            if _ek not in all_entries:
                return False
            _etitle, _ebody = all_entries[_ek]
            _kn, _tn = _ck(name), _ck(_etitle)
            if not _kn:
                return False
            if _kn == _tn or (len(_kn) >= 2 and _kn in _tn):
                return True
            _cited = {_ck(c) for c in re.findall(r'《([^》]+)》', re.sub(r'<[^>]+>', '', _ebody))}
            return _kn in _cited

        for _n in sorted(set(re.findall(r'《([^》]+)》', re.sub(r'<[^>]+>', '', _share_live)))):
            if _ck(_n) not in _have and not any(_ck(_n) in h or h in _ck(_n) for h in _have if len(h) >= 2):
                _hrefs = _linked.get(_n, [])
                if not (_hrefs and all(_s22_link_ok(_n, h) for h in _hrefs)):
                    s22w.append(_n)
    # 规则号 S24 S25。K-S24（第四轮 F0）：同一节内插图编号「图 x.y-N」须按出现顺序 1、2、3…（导图追加后忘了重编号会乱序）
    # K-S25（第四轮第一批）：正文不得有连续重复的中文标点「；；」「，，」「。。」（转换脚本拼接时最易产生）
    s24, s25 = [], []
    for f in sorted(glob.glob(os.path.join(SRC, '[1-6] *', '[1-6].*.md'))):
        sec = os.path.basename(f).split(' ')[0]; nums = []
        for ln, line in enumerate(io.open(f, encoding='utf-8').read().split('\n'), 1):
            m = re.match(r'%%FIG[A-Z]*%%[^|]*\|\s*图\s*' + re.escape(sec) + r'-(\d+)', line)
            if m: nums.append(int(m.group(1)))
            mf = re.match(r'%%FIG[A-Z]*%%\s*figures/(\d+\.\d+-\d+)_[^|]*\|\s*图\s*(\d+\.\d+-\d+)', line)
            if mf and mf.group(1) != mf.group(2):   # 11-19（规则 M8）：图注号与文件号必须一致
                s24.append('%s:%d 图注号 %s 与文件号 %s 不一致' % (os.path.basename(f), ln, mf.group(2), mf.group(1)))
            if not line.startswith('%%') and re.search(r'；；|，，|。。|[。；，][。；，]|：。', line):   # 11-12：混合重复「。；」「；。」也算
                s25.append('%s:%d' % (os.path.basename(f), ln))
        if nums and nums != list(range(1, len(nums) + 1)):
            s24.append('%s 图号顺序 %s' % (sec, '、'.join(map(str, nums))))
    # 规则号 S26。K-S26（第五轮，用户 11-10：「这种太复杂了，看一眼就不想看下去了」）：注的任一行（<br> 分隔）≥ 200 字且含 2 段以上并列（顶层「；」）须分行；第五章两型检查单差异须用表格（K-S22 同时把关）
    s26 = []
    def _top_semis(s):
        d = 0; n = 0
        for ch in s:
            if ch in '（(': d += 1
            elif ch in '）)': d -= 1
            elif ch == '；' and d == 0: n += 1
        return n
    for f in sorted(glob.glob(os.path.join(SRC, '[1-6] *', '[1-6].*.md'))):
        for ln, line in enumerate(io.open(f, encoding='utf-8').read().split('\n'), 1):
            if not line.startswith('注：'): continue
            for seg in line.split('<br>'):
                ps = re.sub(r'<[^>]+>', '', seg)
                if len(ps) >= 200 and _top_semis(ps) >= 1:
                    s26.append('%s:%d（%d 字）' % (os.path.basename(f), ln, len(ps)))
    errors.extend('K-S26 长注未分行（≥ 200 字的并列内容按「；」逐条换行）：' + x for x in s26)
    # 规则号 S27。K-S27（第五轮，用户 11-10「知识点用超链接引到所在位置，减少重复」）：行内知识点链接 <a href="x.y 第 N 条">文字</a> 的目标条目须存在、不指向本条、文字非空
    s27 = []; _items = set()
    for f in sorted(glob.glob(os.path.join(SRC, '[1-6] *', '[1-6].*.md'))):
        _sec = os.path.basename(f).split(' ')[0]
        for _n in re.findall(r'(?m)^### (\d+)\.', io.open(f, encoding='utf-8').read()): _items.add('%s 第 %s 条' % (_sec, _n))
    for f in sorted(glob.glob(os.path.join(SRC, '[1-6] *', '[1-6].*.md'))):
        _sec = os.path.basename(f).split(' ')[0]; _cur = None
        for ln, line in enumerate(io.open(f, encoding='utf-8').read().split('\n'), 1):
            _m = re.match(r'### (\d+)\.', line)
            if _m: _cur = '%s 第 %s 条' % (_sec, _m.group(1))
            for _h, _txt in re.findall(r'<a href="([^"]*)">(.*?)</a>', line):
                if _h not in _items: s27.append('%s:%d 链接目标不存在「%s」' % (os.path.basename(f), ln, _h))
                elif _h == _cur: s27.append('%s:%d 链接指向本条「%s」' % (os.path.basename(f), ln, _h))
                if not re.sub(r'<[^>]+>', '', _txt).strip(): s27.append('%s:%d 链接文字为空' % (os.path.basename(f), ln))
    errors.extend('K-S27 知识点链接：' + x for x in s27)
    # 规则号 S28。K-S28（第五轮，用户点名「下方附两型下降率表」）：<!-- copy:x.y 第 N 条 --> … <!-- /copy --> 里的表须与原条目第一张表逐字一致（只许照抄，改只改原条目）
    s28 = []; _ent = {}
    for f in sorted(glob.glob(os.path.join(SRC, '[1-6] *', '[1-6].*.md'))):
        _sec = os.path.basename(f).split(' ')[0]
        for _m in re.finditer(r'(?ms)^### (\d+)\.[^\n]*\n(.*?)(?=^### |\Z)', io.open(f, encoding='utf-8').read()):
            _tb = re.search(r'(?s)<table.*?</table>', _m.group(2)); _ent['%s 第 %s 条' % (_sec, _m.group(1))] = _tb.group(0) if _tb else None
    for f in sorted(glob.glob(os.path.join(SRC, '[1-6] *', '[1-6].*.md'))):
        for _m in re.finditer(r'(?s)<!-- copy:(\S+ 第 \d+ 条) -->\s*(.*?)\s*<!-- /copy -->', io.open(f, encoding='utf-8').read()):
            _src = _ent.get(_m.group(1))
            if _src is None: s28.append('%s 照抄来源「%s」不存在或没有表' % (os.path.basename(f), _m.group(1)))
            elif re.sub(r'\s+', '', _src) != re.sub(r'\s+', '', _m.group(2)): s28.append('%s 照抄「%s」的表与原表不一致' % (os.path.basename(f), _m.group(1)))
    errors.extend('K-S28 照抄表：' + x for x in s28)
    # 规则号 S29。K-S29（第五轮）：骨架生成器留下的占位「〔待写」「〔图号〕」「〔条号〕」不许入库
    s29 = []
    for f in sorted(glob.glob(os.path.join(SRC, '[1-6] *', '[1-6].*.md'))):
        for ln, line in enumerate(io.open(f, encoding='utf-8').read().split('\n'), 1):
            if re.search(r'〔待写|〔图号〕|〔条号〕', line): s29.append('%s:%d' % (os.path.basename(f), ln))
    errors.extend('K-S29 占位未补写：' + x for x in s29)
    errors.extend('K-S24 插图编号未按出现顺序：' + x for x in s24)
    errors.extend('K-S25 连续重复标点：' + x for x in s25)
    # 规则号 S32。K-S32（11-12 用户截图 5.1.2「一列里有的有句号有的没有」）：表格句末标点规则 A（W01，含序号表同列统一）在源头每次都查——原先只在 Word 全量构建的 K-T24 里查，App 门禁漏掉，漂了 383 格
    _tmp = None
    try:
        import tempfile, json as _json
        _fd, _tmp = tempfile.mkstemp(suffix='.json'); os.close(_fd)      # 12-05：mktemp 已弃用（有竞态），改 mkstemp
        _r = subprocess.run([sys.executable, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'punct_rule.py'), '--repo', os.path.dirname(os.path.abspath(SRC)), '--report', _tmp], capture_output=True, text=True, timeout=300)
        if _r.returncode != 0:
            raise RuntimeError('punct_rule.py 退出码 %d：%s' % (_r.returncode, (_r.stderr or _r.stdout or '').strip()[-200:]))
        with open(_tmp, encoding='utf-8') as _f:
            _pr = _json.load(_f)
        for _x in _pr['改'][:20]: errors.append('K-S32 句末标点（规则 A，跑 punct_rule.py --apply）：%s「%s」%s → %s' % (_x[0], _x[2], _x[4], _x[5]))
        if len(_pr['改']) > 20: errors.append('K-S32 句末标点：另有 %d 格' % (len(_pr['改']) - 20))
    except Exception as _e:
        errors.append('K-S32 句末标点检查没跑成：%s' % _e)
    finally:
        if _tmp and os.path.exists(_tmp):
            os.remove(_tmp)
    # 规则号 S33。K-S33（同上）：中文旁的半角标点「,」「;」「:」（网址、时刻、比例除外）
    s31 = []
    for f in sorted(glob.glob(os.path.join(SRC, '[1-6] *', '[1-6].*.md'))):
        for ln, line in enumerate(io.open(f, encoding='utf-8').read().split('\n'), 1):
            if line.startswith('%%') or line.startswith('<!--'): continue
            _p = re.sub(r'https?://\S+', '', re.sub(r'<[^>]+>', '', line))
            if re.search(r'[\u4e00-\u9fff][,;:](?!//)|(?<![A-Za-z0-9])[,;:][\u4e00-\u9fff]', _p): s31.append('%s:%d' % (os.path.basename(f), ln))
    errors.extend('K-S33 中文旁的半角标点：' + x for x in s31)
    # 规则号 S34。K-S34（2026-11-15 用户，3.2.3「下表前三行为结冰高度上方的最低间隔，这个什么意思？」）：不按行号指代表格内容——
    # 「下表前三行」「（下两行）」「上表第 2 行」这类写法读者要自己数行、改表后还会错位；要区分就拆表，或写行的名称（W15）。CDU「左第 3 行」这类设备行位不算。
    s34 = []
    for f in sorted(glob.glob(os.path.join(SRC, '[1-6] *', '[1-6].*.md'))):
        for ln, line in enumerate(io.open(f, encoding='utf-8').read().split('\n'), 1):
            if line.startswith('%%') or line.startswith('<!--'): continue
            _p = re.sub(r'<[^>]+>', '', line)
            _m = re.search(r'[下上本该此]表(?:的)?[前后第]?\s*[一二三四五六七八九十两0-9]+\s*行|[（(][下上前后][一二三四五六七八九十两0-9]+\s*行[）)]|[前后][一二三四五六七八九十两0-9]+\s*行(?:为|是|对应|适用)', _p)
            if _m: s34.append('%s:%d「%s」' % (os.path.basename(f), ln, _m.group(0)))
    errors.extend('K-S34 按行号指代表格内容（拆表或写行名）：' + x for x in s34)
    # 规则号 S35。K-S35（2026-11-15 用户，3.4.18「第 3、4 行是同样的，为什么不合并单元格呢？」）：首列上下相邻、内容相同的格要合并（rowspan，B45）。
    # 只看首列、正文行（不含表头 / 前提 / 注行）、不带 rowspan / colspan 的格；内容为空或「—」的不算；含嵌套表的表不看。
    s35 = []
    _norm = lambda x: re.sub(r'\s+', '', unescape(re.sub(r'<[^>]+>', '', x)))
    for f in sorted(glob.glob(os.path.join(SRC, '[1-6] *', '[1-6].*.md'))):
        _t = io.open(f, encoding='utf-8').read()
        for _tm in re.finditer(r'<table\b[^>]*>.*?</table>', _t, flags=re.S):
            _tb = _tm.group(0)
            if _tb.count('<table') > 1: continue
            _occ, _first = {}, {}
            for _ri, _rm in enumerate(re.finditer(r'<tr\b([^>]*)>(.*?)</tr>', _tb, flags=re.S)):
                _col = 0; _hdr = bool(re.search(r'\b(hdr|premise|note|fnrow)\b', _rm.group(1)))
                for _cm in re.finditer(r'<t([dh])\b([^>]*)>(.*?)</t[dh]>', _rm.group(2), flags=re.S):
                    while _occ.get((_ri, _col)): _col += 1
                    _rs = int((re.search(r'rowspan="(\d+)"', _cm.group(2)) or [0, 1])[1]); _cs = int((re.search(r'colspan="(\d+)"', _cm.group(2)) or [0, 1])[1])
                    for _a in range(_rs):
                        for _b in range(_cs): _occ[(_ri + _a, _col + _b)] = 1
                    if _col == 0 and not _hdr and _cm.group(1) == 'd' and _rs == 1 and _cs == 1: _first[_ri] = _norm(_cm.group(3))
                    _col += _cs
            for _ri in sorted(_first):
                if _first[_ri] and _first[_ri] not in ('—', '-', '–') and _first.get(_ri + 1) == _first[_ri]:
                    s35.append('%s:%d「%s」' % (os.path.basename(f), _t.count('\n', 0, _tm.start()) + 1, _first[_ri][:20]))
    errors.extend('K-S35 首列相邻同内容的格没合并（rowspan）：' + x for x in s35)
    if s23:
        errors.append('K-S23 第一章又出现节末两型差异条 %d 处（SD-258：两型差异写进讲该话题的条目）：%s' % (len(s23), '、'.join(s23)))
    if s22:
        errors.append('K-S22 第六章融合后的检查 %d 处：%s' % (len(s22), '、'.join(s22[:6])))
    if s22w:
        warns.append('K-S22 5.1 共有两型差异条列出的检查单第五章没有同名条目 %d 张（只在 QRH 的，逐张看）：%s' % (len(s22w), '、'.join(s22w)))
    # S44 / K-S44（2026-12-07 用户：「一个一格表格里面要么只放灯的截图要么只放文字，不要既有文字又有灯的截图……没有很有利于排版就只用文字」，SD-301）：
    # 表格格内有 <img> 又有可见文字（读屏用 <span class="sr"> 不算）即报；嵌套表的外层格不看
    s44 = []
    for f in files:
        _t = open(f, encoding='utf-8').read()
        for _m in re.finditer(r'<t([dh])\b[^>]*>(.*?)</t\1>', _t, flags=re.S):
            _c = _m.group(2)
            if '<img' not in _c or '<table' in _c:
                continue
            _v = re.sub(r'<[^>]+>', '', re.sub(r'<span class="sr">.*?</span>', '', _c, flags=re.S)).strip()
            if _v:
                s44.append('%s:%d「%s」' % (os.path.basename(f), _t.count('\n', 0, _m.start()) + 1, _v[:16]))
    errors.extend('K-S44 表格一格里既有图又有文字（只放图或只放文字，现行规则 3.3）：' + x for x in s44)
    s39, s40, s41, s42 = numeric_hits
    errors.extend('K-S39 同一条目注 ≥ 5 行（并回表格行或合并标签，现行规则 3.5）：' + x for x in s39)
    warns.extend('K-S40 连续两张表之间没有表题或正文（现行规则 3.2）：' + x for x in s40)
    errors.extend('K-S41 第五章 callouts 受管块正上方有表题（现行规则 3.2）：' + x for x in s41)
    errors.extend('K-S42 「注：补充——」机械合并注（每条注独立成段，现行规则 3.5）：' + x for x in s42)
    for label, hits in zip(('S15 同条注 ≥ 4', 'S16 空注', 'S17 元注关键词'), note_hints):
        if hits or not QUIET:
            print(f'  提示  K-{label} {len(hits)} 处' + ('：' + '、'.join(hits[:8]) if hits else ''))
    if not QUIET:
        print('笔记 %d 节，文件 %d 个' % (notes, len(files)))
    for w in warns:
        print('  警告  %s' % w)
    for e in errors:
        print('  错误  %s' % e)
    if not QUIET and not errors and not warns:
        print('  全部通过')

    sys.exit(1 if errors else 0)


if __name__ == '__main__':
    main()
