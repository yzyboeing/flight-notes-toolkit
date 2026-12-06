"""生成式属性测试：punct_rule.fix_item 幂等性、标签保形与尾标点清零（固定种子随机样例）。"""
import importlib.util
from pathlib import Path
import random, re, unittest

TOOLS = Path(__file__).parents[1] / 'tools'
spec = importlib.util.spec_from_file_location('punct_rule_mod', TOOLS / 'punct_rule.py')
pr = importlib.util.module_from_spec(spec); spec.loader.exec_module(pr)

TAG_RE = re.compile(r'<[^>]+>')
TRAIL_PUNCT_RE = re.compile(r'[。；;，,](?:\s|</[A-Za-z][A-Za-z0-9]*>)*$')

CORES = [
    '自动断开', '不要起飞', '系统转到备用方式', '当高度低于 400ft 时接通',
    '压力正常（见图）', '仅 737-8', 'A → B → C', '标题', '100 kt', '—',
]
WRAPS = [
    ('', ''),
    ('<strong>', '</strong>'),
    ('<em>', '</em>'),
    ('<span class="red">', '</span>'),
    ('<strong><em>', '</em></strong>'),
    ('<h1>', '</h1>'),
    ('<SPAN class="red">', '</SPAN>'),
]
TAILS = ['', '。', '；', ';', '，', ',', '。。', '。；', '；。', '，。', '。。；']


class PunctPropertyTests(unittest.TestCase):
    def test_fix_item_idempotent_and_tag_preserving_300_cases(self):
        rng = random.Random(20261206)
        for _ in range(300):
            core = rng.choice(CORES)
            pre, suf = rng.choice(WRAPS)
            inner_tail = rng.choice(TAILS)
            outer_tail = rng.choice(['', '。', '；', '。。', ' '])
            raw = f'{pre}{core}{inner_tail}{suf}{outer_tail}'
            for want in ('', '。', '；'):
                once = pr.fix_item(raw, want)
                twice = pr.fix_item(once, want)
                self.assertEqual(once, twice, f'非幂等: raw={raw!r} want={want!r} once={once!r} twice={twice!r}')
                self.assertEqual(TAG_RE.findall(raw), TAG_RE.findall(once), f'标签受损: raw={raw!r} once={once!r}')
                if want == '':
                    self.assertIsNone(TRAIL_PUNCT_RE.search(once), f'残留尾标点: raw={raw!r} once={once!r}')
                else:
                    self.assertTrue(once.endswith(want), f'未以目标标点结尾: raw={raw!r} want={want!r} once={once!r}')

    def test_regression_double_punct_and_tag_variants(self):
        self.assertEqual(pr.fix_item('<span class="red">不要起飞。。</span>', ''), '<span class="red">不要起飞</span>')
        self.assertEqual(pr.fix_item('压力低。；', ''), '压力低')
        self.assertEqual(pr.fix_item('<h1>标题。</h1>', ''), '<h1>标题</h1>')
        self.assertEqual(pr.fix_item('<SPAN class="red">不要起飞。</SPAN>', ''), '<SPAN class="red">不要起飞</SPAN>')


if __name__ == '__main__':
    unittest.main()
