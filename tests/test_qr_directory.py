#!/usr/bin/env python3
"""3C：qr_directory.py 完备性、断链、漏挂靠与相关知识点约束防回归单测（纯中性合成、零私有库依赖）。"""
import ast
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
QR_SCRIPT = ROOT / 'tools' / 'qr_directory.py'

CHAPTER_DIRS = {
    '1': '1 章1',
    '2': '2 章2',
    '3': '3 章3',
    '4': '4 章4',
    '5': '5 章5',
}

SEC_MAX_ENTRY = {
    '1.1': 9, '1.2': 27, '1.3': 3, '1.4': 16, '1.5': 2, '1.6': 2, '1.7': 21,
    '1.8': 2, '1.9': 2, '1.10': 7, '1.11': 25, '1.12': 2, '1.13': 9, '1.14': 10, '1.15': 16,
    '2.1': 6, '2.2': 9, '2.3': 11, '2.4': 6, '2.5': 7, '2.6': 7, '2.7': 17, '2.8': 9, '2.9': 5, '2.10': 12,
    '3.1': 3, '3.2': 10, '3.3': 10, '3.4': 21, '3.5': 9, '3.6': 7, '3.7': 4, '3.8': 3,
    '3.9': 16, '3.10': 5, '3.11': 2, '3.12': 2, '3.13': 1, '3.14': 4,
    '4.1': 5, '4.2': 4, '4.3': 3, '4.4': 4, '4.5': 3, '4.6': 6, '4.7': 4,
    '5.1': 15, '5.2': 12, '5.3': 2, '5.4': 2, '5.5': 2, '5.6': 2, '5.7': 2, '5.8': 3,
    '5.9': 2, '5.10': 2, '5.11': 2, '5.12': 2, '5.13': 2, '5.14': 2, '5.15': 6, '5.16': 2,
    '5.17': 2, '5.18': 2, '5.19': 7, '5.20': 5, '5.21': 11, '5.22': 13, '5.23': 1,
}


def _required_section_themes():
    """直接从 qr_directory.py 的 AST 读取 XREF 动态主题键，不在测试里硬编码任何真实节名。"""
    tree = ast.parse(QR_SCRIPT.read_text(encoding='utf-8'))
    xref_keys = []
    static_themes = set()
    for node in tree.body:
        if not isinstance(node, ast.Assign):
            continue
        for tgt in node.targets:
            if isinstance(tgt, ast.Name) and tgt.id == 'XREF' and isinstance(node.value, ast.Dict):
                for k in node.value.keys:
                    if isinstance(k, ast.Constant) and isinstance(k.value, str):
                        xref_keys.append(k.value)
            elif isinstance(tgt, ast.Name) and tgt.id == 'DIMS':
                for sub in ast.walk(node.value):
                    if isinstance(sub, ast.Dict):
                        for k, v in zip(sub.keys, sub.values):
                            if (
                                isinstance(k, ast.Constant) and k.value == 'theme'
                                and isinstance(v, ast.Constant) and isinstance(v.value, str)
                            ):
                                static_themes.add(v.value)
    return [k for k in xref_keys if k not in static_themes]


def _synthetic_titles():
    """把脚本必需的 XREF 动态主题键分配到 1/3/4 章占位节，其余节名均用中性占位。"""
    titles = {sid: f'节{sid.replace(".", "_")}' for sid in SEC_MAX_ENTRY}
    theme_slots = [sid for sid in SEC_MAX_ENTRY if sid.split('.')[0] in ('1', '3', '4')]
    dynamic_themes = _required_section_themes()
    assert len(dynamic_themes) <= len(theme_slots), 'XREF 动态主题数超过可用节槽'
    for sid, theme in zip(theme_slots, dynamic_themes):
        titles[sid] = theme
    return titles


def _build_synthetic_repo(base: Path, omit_entries=(), extra_files=None, rel_map=None):
    notes = base / 'notes_src'
    for d in CHAPTER_DIRS.values():
        (notes / d).mkdir(parents=True, exist_ok=True)
    omit = set(omit_entries)
    titles = _synthetic_titles()
    total_entries = 0
    for sid, max_n in SEC_MAX_ENTRY.items():
        ch = sid.split('.')[0]
        title = titles[sid]
        file_stem = f'{sid} 节{sid.replace(".", "_")}'
        chunks = [f'---\nid: "{sid}"\ntitle_cn: "{title}"\n---\n\n# {sid}　{title}\n']
        for n in range(1, max_n + 1):
            key = f'{sid} {n}'
            if key in omit:
                continue
            total_entries += 1
            suffix = '【737-8】' if key == '1.1 1' else ''
            chunks.append(f'### {n}. 条目{sid.replace(".", "_")}_{n}{suffix}\n\n正文 {key}。\n')
        (notes / CHAPTER_DIRS[ch] / f'{file_stem}.md').write_text('\n'.join(chunks), encoding='utf-8')
    for rel, content in (extra_files or {}).items():
        p = notes / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(content, encoding='utf-8')
    if rel_map is not None:
        (base / '相关知识点源.json').write_text(
            json.dumps({'rel': rel_map}, ensure_ascii=False, indent=2),
            encoding='utf-8',
        )
    return total_entries


class QrDirectoryTests(unittest.TestCase):
    def _run_qr(self, repo: Path, out: Path):
        return subprocess.run(
            [sys.executable, str(QR_SCRIPT), '--repo', str(repo), '--out', str(out)],
            capture_output=True, text=True, encoding='utf-8',
        )

    def test_complete_repo_direct_coverage_and_empty_rel_filtering(self):
        with tempfile.TemporaryDirectory(prefix='qr-dir-ok-') as td:
            repo = Path(td)
            rel_map = {
                '1.1 1': [{'k': '1.2 1', 'why': '跨节关联'}],
                '1.7 21': [],  # 空列表应被安全滤除而不报错
            }
            total = _build_synthetic_repo(repo, rel_map=rel_map)
            out = repo / 'build' / '速查目录.json'
            res = self._run_qr(repo, out)
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)

            dims = json.loads(out.read_text(encoding='utf-8'))
            direct_keys = [
                item.split('|')[0]
                for d in dims for t in d['themes'] for item in t['items']
                if item.split('|')[2] == ''
            ]
            self.assertEqual(len(direct_keys), total)
            self.assertEqual(len(set(direct_keys)), total)

            rel_out = json.loads((repo / 'build' / '相关知识点.json').read_text(encoding='utf-8'))
            self.assertIn('1.1 1', rel_out['rel'])
            self.assertNotIn('1.7 21', rel_out['rel'])

    def test_broken_xref_entry_fails(self):
        with tempfile.TemporaryDirectory(prefix='qr-dir-xref-') as td:
            repo = Path(td)
            _build_synthetic_repo(repo, omit_entries=('3.6 3',))
            res = self._run_qr(repo, repo / 'build' / '速查目录.json')
            self.assertNotEqual(res.returncode, 0)
            self.assertIn('速查目录自检失败', res.stdout + res.stderr)
            self.assertIn('3.6 3', res.stdout + res.stderr)

    def test_unmapped_entry_without_direct_slot_fails(self):
        with tempfile.TemporaryDirectory(prefix='qr-dir-nodirect-') as td:
            repo = Path(td)
            extra = {
                '6 章6/6.1 节6_1.md': '---\nid: "6.1"\ntitle_cn: "节6_1"\n---\n\n### 1. 孤立条\n\n正文。\n'
            }
            _build_synthetic_repo(repo, extra_files=extra)
            res = self._run_qr(repo, repo / 'build' / '速查目录.json')
            self.assertNotEqual(res.returncode, 0)
            self.assertIn('没有直接项', res.stdout + res.stderr)
            self.assertIn('6.1 1', res.stdout + res.stderr)

    def test_related_broken_link_adjacent_overflow_and_long_why_fail(self):
        bad_cases = (
            ({'1.1 1': [{'k': '9.9 99', 'why': '断链'}]}, '目标不存在'),
            ({'9.9 1': [{'k': '1.1 1', 'why': '坏键'}]}, '键不存在'),
            ({'1.1 1': [{'k': '1.1 2', 'why': '相邻'}]}, '同节相邻'),
            ({'1.1 1': [{'k': '1.2 1', 'why': '这段关联理由故意写超过十二个字'}]}, 'why 超 12 字'),
            ({'1.1 1': [{'k': f'1.2 {i}', 'why': '多'} for i in range(1, 7)]}, '超过 5 条'),
        )
        for rel_map, expect in bad_cases:
            with tempfile.TemporaryDirectory(prefix='qr-dir-relbad-') as td:
                repo = Path(td)
                _build_synthetic_repo(repo, rel_map=rel_map)
                res = self._run_qr(repo, repo / 'build' / '速查目录.json')
                self.assertNotEqual(res.returncode, 0, f'expect fail for {expect}')
                self.assertIn(expect, res.stdout + res.stderr)


if __name__ == '__main__':
    unittest.main()
