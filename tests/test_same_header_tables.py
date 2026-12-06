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
    """归档的 check_layout.py 里 R5 原文，按单文件执行，返回报错的条目数。"""
    src = open(os.path.join(TOOLS, 'archive', 'check_layout.py'), encoding='utf-8').read()
    blk = src[src.index('R5_EXEMPT = '):src.index('# V 成品通用校验')]
    blk = blk.replace("for _f in sorted(_g.glob(os.path.join(REPO, 'notes_src/[1-6]*/*.md'))):", 'for _f in [FILE]:')
    blk = blk.replace("open(_f, encoding='utf-8').read()", 'BODY')

    def run(body):
        out = []
        env = {'re': re, 'os': os, 'FILE': '1.1 测试.md', 'BODY': body, 'err': lambda c, msg: out.append(msg)}
        exec(blk, env)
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
