"""P6 / P7 生成式不变量测试：
- P6：check_src.table_occupancy 在 200 组随机合法/错列 colspan+rowspan 表格上严格区分均匀占列与错列；
- P7：same_header_tables 跨条目/跨节隔离（不同条目里的同表头表绝不误报）；
- K- 规则号在 checks.md 里无重复登记。
"""
import importlib.util
from pathlib import Path
import random, re, sys, unittest

ROOT = Path(__file__).parents[1]
TOOLS = ROOT / 'tools'


def load_check_src():
    sp = importlib.util.spec_from_file_location('check_src_props', TOOLS / 'check_src.py')
    m = importlib.util.module_from_spec(sp)
    argv = sys.argv
    sys.argv = ['check_src.py']
    try:
        sp.loader.exec_module(m)
    finally:
        sys.argv = argv
    return m


def gen_balanced_table(rng, n_rows, n_cols):
    occ = set()
    rows_html = []
    for r in range(n_rows):
        cells = []
        c = 0
        while c < n_cols:
            if (r, c) in occ:
                c += 1
                continue
            max_cs = 1
            while c + max_cs < n_cols and (r, c + max_cs) not in occ:
                max_cs += 1
            cs = rng.randint(1, min(max_cs, 3))
            rs = 1 if r == 0 else rng.randint(1, min(n_rows - r, 3))
            for dr in range(rs):
                for dc in range(cs):
                    occ.add((r + dr, c + dc))
            tag = 'th' if r == 0 else 'td'
            attrs = (f' colspan="{cs}"' if cs > 1 else '') + (f' rowspan="{rs}"' if rs > 1 else '')
            cells.append(f'<{tag}{attrs}>格{r}_{c}</{tag}>')
            c += cs
        cls = ' class="hdr"' if r == 0 else ''
        rows_html.append(f'<tr{cls}>{"".join(cells)}</tr>')
    return '<table>\n' + '\n'.join(rows_html) + '\n</table>'


class RuleInvariantProps(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cs = load_check_src()

    def test_p6_table_occupancy_balanced_and_broken_200_cases(self):
        rng = random.Random(20261206)
        for _ in range(200):
            n_rows = rng.randint(2, 6)
            n_cols = rng.randint(2, 5)
            good = gen_balanced_table(rng, n_rows, n_cols)
            occ = self.cs.table_occupancy(good)
            self.assertEqual(occ, [n_cols] * n_rows, f'合法表占列异常: {occ}\n{good}')
            # 在最后一行多加一个 <td>，必触发占列不均
            last_tr = good.rfind('</tr>')
            bad = good[:last_tr] + '<td>多出格</td>' + good[last_tr:]
            occ_bad = self.cs.table_occupancy(bad)
            self.assertNotEqual(len(set(occ_bad)), 1, f'错列表未检出: {occ_bad}\n{bad}')

    def test_p7_same_header_tables_isolated_across_entries(self):
        tbl = '<table>\n<tr class="hdr"><th>项目</th><th>说明</th></tr>\n<tr><td>甲</td><td>乙。</td></tr>\n</table>'
        doc = f'### 1. 条目甲\n\n{tbl}\n\n### 2. 条目乙\n\n{tbl}\n\n### 3. 条目丙\n\n{tbl}\n'
        self.assertEqual(self.cs.same_header_tables(doc), [])
        bad_doc = f'### 1. 条目甲\n\n{tbl}\n\n注：仅隔注。\n\n{tbl}\n\n### 2. 条目乙\n\n{tbl}\n'
        self.assertEqual(self.cs.same_header_tables(bad_doc), ['1. 条目甲'])

    def test_p6_checks_md_rule_ids_unique(self):
        checks_md = ROOT / 'prompt' / 'checks.md'
        self.assertTrue(checks_md.is_file(), '缺少 prompt/checks.md')
        text = checks_md.read_text(encoding='utf-8')
        sec = text.split('## 检查器规则号（K-）', 1)
        self.assertEqual(len(sec), 2, 'prompt/checks.md 缺少「## 检查器规则号（K-）」一节')
        table = sec[1].split('\n## ', 1)[0]
        ids = []
        for line in table.splitlines():
            m = re.match(r'\|\s*(K-[^|]+?)\s*\|', line)
            if not m or '（' in m.group(1):
                continue
            cell = m.group(1).replace('K-', '')
            for part in re.split(r'[、,]', cell):
                part = part.strip()
                r = re.fullmatch(r'([A-Z]+)(\d+)\s*～\s*([A-Z]*)(\d+)', part)
                if r:
                    w = len(r.group(2)) if r.group(2).startswith('0') else 0
                    for n in range(int(r.group(2)), int(r.group(4)) + 1):
                        ids.append('K-' + r.group(1) + (str(n).zfill(w) if w else str(n)))
                elif re.fullmatch(r'[A-Z]+\d*', part):
                    ids.append('K-' + part)
        self.assertGreater(len(ids), 50, f'checks.md 现行规则号提取数过少（防止正则 0 匹配假通过）：{len(ids)}')
        dups = sorted({x for x in ids if ids.count(x) > 1})
        self.assertEqual(dups, [], f'checks.md 现行检查表存在重复规则号: {dups}')


if __name__ == '__main__':
    unittest.main()
