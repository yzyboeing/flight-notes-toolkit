"""move_items.py 生成式测试（12-05 提速瘦身轮）：合成笔记库 + 固定种子随机改号方案，逐条核对性质。
性质：① 条目内容守恒（每条正文恰好出现一次）；② 正文条目地址与双链改号后仍指向原来那一条；
③ 根目录 JSON 的「x.y N」键随改号走、值仍对应原条目；④ merge 产生重复键时报 ✗（7dff2af 守卫）；
⑤ --study 时学习系统 tools/search_tasks.json 的 k 随改号走（12-05 补：以前漏改、靠手工同步）。
只用合成数据，不读真实笔记。"""
import json
import os
import random
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TOOL = ROOT / 'tools' / 'move_items.py'
SECS = {'1.1': '甲', '1.2': '乙'}
DIR = '1 系统'


def make_repo(base, rng, n_items):
    src = base / 'notes_src' / DIR
    src.mkdir(parents=True)
    items = {s: list(range(1, n + 1)) for s, n in zip(SECS, n_items)}
    allk = [(s, i) for s in items for i in items[s]]
    refs = {}
    for s, title in SECS.items():
        parts = ['---\nid: "%s"\ntitle_cn: "%s"\naircraft: ["NG"]\nsource: ["FCOM"]\nrelated: []\nupdated: "2026-01-01"\n---\n\n# %s　%s\n\n节首说明。' % (s, title, s, title)]
        for i in items[s]:
            ts, ti = rng.choice(allk)
            refs[(s, i)] = (ts, ti)
            link = rng.random() < 0.5
            ref = '[[%s %s|%s 第 %d 条]]' % (ts, SECS[ts], ts, ti) if link else '%s 第 %d 条' % (ts, ti)
            parts.append('### %d. 条目%s-%d\n\nBODY<%s-%d> 参见 %s。' % (i, s, i, s, i, ref))
        (src / ('%s %s.md' % (s, title))).write_text('\n\n'.join(parts[:2]) + '\n\n' + '\n\n\n'.join(parts[2:]) + '\n', encoding='utf-8')
    (src / '_1 系统目录.md').write_text('# 目录\n\n| 编号 | 知识点 |\n|---|---|\n' + ''.join('| %s | [[%s %s]] |\n' % (s, s, t) for s, t in SECS.items()), encoding='utf-8')
    (base / 'notes_src' / 'MANIFEST.txt').write_text('# manifest\n' + ''.join('%s    %s/%s %s.md\n' % (s, DIR, s, t) for s, t in SECS.items()), encoding='utf-8')
    (base / 'idx.json').write_text(json.dumps({'%s %d' % k: 'BODY<%s-%d>' % k for k in allk}, ensure_ascii=False, indent=1), encoding='utf-8')
    return allk, refs


def random_plan(rng, allk, merge):
    pool = list(allk)
    merged = {}
    if merge:
        a, b = rng.sample(pool, 2)
        merged[a] = b
        pool.remove(a)
    rng.shuffle(pool)
    cut = rng.randint(1, len(pool) - 1)
    secs = [{'id': s, 'dir': DIR, 'title': SECS[s], 'fm': s, 'items': ['%s %d' % k for k in chunk]}
            for s, chunk in zip(SECS, (pool[:cut], pool[cut:]))]
    return {'sections': secs, 'merge': {'%s %d' % k: '%s %d' % v for k, v in merged.items()}}, merged


def run_tool(base, plan, study=None):
    pf = base / 'plan.json'
    pf.write_text(json.dumps(plan, ensure_ascii=False), encoding='utf-8')
    cmd = [sys.executable, str(TOOL), '--repo', str(base), '--plan', str(pf), '--trash', str(base / '_trash'), '--apply']
    if study:
        cmd += ['--study', str(study)]
    return subprocess.run(cmd, capture_output=True, text=True)


def read_items(base):
    out = {}
    for f in (base / 'notes_src' / DIR).glob('1.*.md'):
        s = f.name.split(' ')[0]
        for m in re.finditer(r'(?ms)^### (\d+)\. .*?\n(.*?)(?=^### |\Z)', f.read_text(encoding='utf-8')):
            out[(s, int(m.group(1)))] = m.group(2)
    return out


class MoveItemsProperties(unittest.TestCase):
    def check_once(self, seed, merge):
        rng = random.Random(seed)
        with tempfile.TemporaryDirectory() as d:
            base = Path(d)
            allk, refs = make_repo(base, rng, (rng.randint(2, 7), rng.randint(2, 7)))
            plan, merged = random_plan(rng, allk, merge)
            r = run_tool(base, plan)
            self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
            items = read_items(base)
            where = {}
            for k, body in items.items():
                toks = re.findall(r'BODY<(\d\.\d)-(\d+)>', body)
                self.assertEqual(len(toks), 1, (seed, k, body))
                where[(toks[0][0], int(toks[0][1]))] = k
            self.assertEqual(set(where), set(allk) - set(merged), seed)            # ①
            for orig, newk in where.items():                                        # ②
                tgt = refs[orig]
                want = where[merged.get(tgt, tgt)]
                got = re.search(r'(\d\.\d) 第 (\d+) 条', items[newk])
                self.assertEqual((got.group(1), int(got.group(2))), want, (seed, orig, items[newk]))
            idx = json.loads((base / 'idx.json').read_text(encoding='utf-8'),
                             object_pairs_hook=lambda p: p)                         # ③（保留重复键）
            dup = len(idx) != len({k for k, _ in idx})
            if not dup:
                for k, v in idx:
                    o = re.match(r'BODY<(\d\.\d)-(\d+)>', v)
                    o = (o.group(1), int(o.group(2)))
                    s, n = k.split(' ')
                    self.assertEqual((s, int(n)), where[merged.get(o, o)], (seed, k, v))
            else:                                                                   # ④
                self.assertIn('重复键', r.stdout, seed)

    def test_random_plans_without_merge(self):
        for seed in range(40):
            self.check_once(seed, merge=False)

    def test_random_plans_with_merge(self):
        for seed in range(100, 140):
            self.check_once(seed, merge=True)

    def test_merge_duplicate_key_reported(self):
        """7dff2af：merge 后 JSON 键撞车必须报出来（父提交无此报告，本测试在父提交上失败）。"""
        rng = random.Random(7)
        with tempfile.TemporaryDirectory() as d:
            base = Path(d)
            allk, _ = make_repo(base, rng, (3, 3))
            plan = {'sections': [{'id': '1.1', 'dir': DIR, 'title': '甲', 'fm': '1.1', 'items': ['1.1 1', '1.1 2', '1.1 3']},
                                 {'id': '1.2', 'dir': DIR, 'title': '乙', 'fm': '1.2', 'items': ['1.2 1', '1.2 2']}],
                    'merge': {'1.2 3': '1.2 1'}}
            r = run_tool(base, plan)
            self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
            self.assertIn('✗ 改号后 JSON 出现重复键', r.stdout)

    def test_study_search_tasks_follow(self):
        """12-05：--study 时 tools/search_tasks.json 的条目键随改号走（以前漏改，靠手工同步）。"""
        rng = random.Random(11)
        with tempfile.TemporaryDirectory() as d:
            base = Path(d)
            make_repo(base, rng, (3, 3))
            study = base / 'study'
            (study / 'tools').mkdir(parents=True)
            (study / 'tools' / 'search_tasks.json').write_text(json.dumps([{'id': 'S1', 'steps': [{'q': 'x', 'k': '1.1 3'}]}], ensure_ascii=False), encoding='utf-8')
            plan = {'sections': [{'id': '1.1', 'dir': DIR, 'title': '甲', 'fm': '1.1', 'items': ['1.1 3', '1.1 1', '1.1 2']},
                                 {'id': '1.2', 'dir': DIR, 'title': '乙', 'fm': '1.2', 'items': ['1.2 1', '1.2 2', '1.2 3']}]}
            r = run_tool(base, plan, study=study)
            self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
            t = json.loads((study / 'tools' / 'search_tasks.json').read_text(encoding='utf-8'))
            self.assertEqual(t[0]['steps'][0]['k'], '1.1 1')


if __name__ == '__main__':
    unittest.main()
