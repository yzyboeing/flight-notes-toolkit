"""R5（SD-154）从 check_layout 移进 check_src（12-05 第二批，PDF 总检查归档）：
随机生成条目，新实现 check_src.same_header_tables 与归档的 check_layout 原逻辑逐例比对（同一判定），并核对两个典型例。"""
import importlib.util, os, random, re, sys, unittest

HERE = os.path.dirname(os.path.abspath(__file__))
TOOLS = os.path.join(HERE, '..', 'tools')


def load_check_src():
    sp = importlib.util.spec_from_file_location('check_src_r5', os.path.join(TOOLS, 'check_src.py'))
    m = importlib.util.module_from_spec(sp)
    argv = sys.argv; sys.argv = ['check_src.py']
    try:
        sp.loader.exec_module(m)
    finally:
        sys.argv = argv
    return m


def legacy_oracle():
    """原 check_layout.py（已从 tools/archive 移除，历史保留在 git）中冻结的 R5 参照实现。"""
    R5_EXEMPT = {
        ('*', '电气故障处置'), ('*', '各类液压故障处置'), ('*', '备用液压故障的处置'),
        ('*', 'GPS 干扰对各系统的影响'), ('*', '起飞程序职责交接与推力管理矩阵'),
    }

    def run(body):
        out = []
        _sec = '1.1'
        for _m in re.finditer(r'(?ms)^#{3,4} ([^\n]*)\n(.*?)(?=^#{2,4} |\Z)', body):
            _id = _m.group(1).split('　')[0].split(' ')[0]
            if (_sec, _id) in R5_EXEMPT or any(_a in ('*', _sec) and len(_b) > 3 and _b in _m.group(1) for _a, _b in R5_EXEMPT):
                continue
            _tb = list(re.finditer(r'(?s)<table[^>]*>.*?</table>', _m.group(2)))
            _hd = lambda t: re.sub(r'<[^>]+>|\s', '', (re.search(r'<tr class="hdr">(.*?)</tr>', t, re.S) or [0, ''])[1])
            for _a, _b in zip(_tb, _tb[1:]):
                _gap = [p.strip() for p in re.split(r'\n\s*\n', _m.group(2)[_a.end():_b.start()]) if p.strip()]
                if _hd(_a.group(0)) and _hd(_a.group(0)) == _hd(_b.group(0)) and all(p.startswith('注') for p in _gap):
                    out.append(_m.group(1).strip()[:24])
        return len(out)
    return run


def table(h):
    return '<table>\n<tr class="hdr"><th>%s</th><th>值</th></tr>\n<tr><td>甲</td><td>1</td></tr>\n</table>' % h


def entry(rng, i):
    parts = []
    for _ in range(rng.randint(0, 4)):
        kind = rng.random()
        if kind < 0.45: parts.append(table(rng.choice(['项目', '状态', '项目'])))
        elif kind < 0.75: parts.append(rng.choice(['注：说明一。', '注：<br>说明二。']))
        else: parts.append(rng.choice(['正文一句。', '另起一段说明。']))
    title = rng.choice(['%d. 条目' % i, '%d. 电气故障处置' % i, '%d. 普通条目甲' % i])
    return '### %s\n\n%s\n' % (title, '\n\n'.join(parts))


class SameHeaderTables(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cs = load_check_src()
        cls.legacy = staticmethod(legacy_oracle())

    def test_examples(self):
        bad = '### 1. 甲\n\n%s\n\n注：只隔注。\n\n%s\n' % (table('项目'), table('项目'))
        ok = '### 1. 甲\n\n%s\n\n正文隔开。\n\n%s\n' % (table('项目'), table('项目'))
        self.assertEqual(self.cs.same_header_tables(bad), ['1. 甲'])
        self.assertEqual(self.cs.same_header_tables(ok), [])

    def test_matches_legacy_check_layout(self):
        rng = random.Random(20261205)
        hits = 0
        for n in range(400):
            body = '\n'.join(entry(rng, i) for i in range(1, rng.randint(1, 4) + 1))
            new = len(self.cs.same_header_tables(body))
            self.assertEqual(new, self.legacy(body), body)
            hits += new > 0
        self.assertGreater(hits, 20, '生成的样本里违例太少，测不出差别')


if __name__ == '__main__':
    unittest.main()
