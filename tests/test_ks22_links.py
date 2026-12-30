#!/usr/bin/env python3
"""2A：K-S22 共有差异检查单直链核验单测（中性合成数据；有效直链放行，断链/错链/注释绕过均仍报警）。"""
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
CHECK_SRC = ROOT / 'tools' / 'check_src.py'


def _make_section(sid, title, body):
    return (
        f'---\nid: "{sid}"\ntitle_cn: "{title}"\naircraft: ["A", "B"]\n'
        f'source: ["MANUAL"]\nupdated: "2026-12-30"\n---\n\n# {sid}　{title}\n\n{body}\n'
    )


class KS22LinkValidationTests(unittest.TestCase):
    def _run_check(self, share_body, extra_files=None):
        with tempfile.TemporaryDirectory(prefix='ks22-test-') as td:
            repo = Path(td)
            (repo / '成品禁用词.json').write_text('{"words": [], "patterns": []}\n', encoding='utf-8')
            notes = repo / 'notes_src'
            (notes / '1 章1').mkdir(parents=True)
            (notes / '4 章4').mkdir(parents=True)
            (notes / '5 故障处置').mkdir(parents=True)

            (notes / '1 章1' / '1.1 节1_1.md').write_text(
                _make_section('1.1', '节1_1', '### 1. 无关条目甲\n\n仅用于负对照，不涉及目标检查单。'),
                encoding='utf-8',
            )
            (notes / '4 章4' / '4.5 节4_5.md').write_text(
                _make_section(
                    '4.5', '节4_5',
                    '### 1. 检查单甲规避与处置\n\n正文说明《检查单甲》执行条件。',
                ),
                encoding='utf-8',
            )
            (notes / '5 故障处置' / '5.6 节5_6.md').write_text(
                _make_section(
                    '5.6', '节5_6',
                    '### 1. 检查单丙主条\n\n正文同时覆盖《检查单乙》。\n\n'
                    '### 2. 无关条目乙\n\n仅用于负对照，未提及任何目标检查单。',
                ),
                encoding='utf-8',
            )
            (notes / '5 故障处置' / '5.1 节5_1.md').write_text(
                _make_section(
                    '5.1', '节5_1',
                    f'### 1. 多张检查单共有的两型差异\n\n{share_body}',
                ),
                encoding='utf-8',
            )
            for rel, content in (extra_files or {}).items():
                p = notes / rel
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_text(content, encoding='utf-8')

            res = subprocess.run(
                [sys.executable, str(CHECK_SRC), '--src', str(notes), '--quiet'],
                capture_output=True, text=True, encoding='utf-8',
            )
            full_out = res.stdout + '\n' + res.stderr
            s22_warns = [line for line in full_out.splitlines() if 'K-S22' in line]
            return res.returncode, s22_warns, full_out

    def test_valid_title_and_body_links_pass(self):
        _, warns, out = self._run_check(
            '涉及：<a href="4.5 第 1 条">《检查单甲》</a>、<a href="5.6 第 1 条">《检查单乙》</a>、'
            '《检查单丙主条》。'
        )
        self.assertEqual(warns, [], out)

    def test_broken_link_still_warns(self):
        _, warns, _ = self._run_check('涉及：<a href="9.9 第 99 条">《检查单甲》</a>。')
        self.assertTrue(any('检查单甲' in w for w in warns), warns)

    def test_wrong_target_entry_still_warns(self):
        _, warns, _ = self._run_check(
            '涉及：<a href="1.1 第 1 条">《检查单甲》</a>、<a href="5.6 第 2 条">《检查单乙》</a>。'
        )
        self.assertTrue(any('检查单甲' in w and '检查单乙' in w for w in warns), warns)

    def test_commented_out_link_does_not_exempt(self):
        _, warns, _ = self._run_check(
            '涉及：《检查单甲》<!-- <a href="4.5 第 1 条">《检查单甲》</a> -->。'
        )
        self.assertTrue(any('检查单甲' in w for w in warns), warns)

    def test_unclosed_comment_link_does_not_exempt(self):
        _, warns, _ = self._run_check(
            '涉及：《检查单甲》<!-- <a href="4.5 第 1 条">《检查单甲》</a>'
        )
        self.assertTrue(any('检查单甲' in w for w in warns), warns)

    def test_target_mention_only_in_html_comment_still_warns(self):
        extra = {
            '5 故障处置/5.6 节5_6.md': _make_section(
                '5.6', '节5_6',
                '### 1. 检查单丙主条\n\n正文只讲主条。<!-- 《检查单乙》 -->',
            )
        }
        _, warns, _ = self._run_check('涉及：<a href="5.6 第 1 条">《检查单乙》</a>。', extra_files=extra)
        self.assertTrue(any('检查单乙' in w for w in warns), warns)

    def test_whole_target_entry_inside_html_comment_still_warns(self):
        extra = {
            '4 章4/4.5 节4_5.md': _make_section(
                '4.5', '节4_5',
                '<!--\n### 1. 检查单甲规避与处置\n\n说明《检查单甲》。\n-->',
            )
        }
        _, warns, _ = self._run_check('涉及：<a href="4.5 第 1 条">《检查单甲》</a>。', extra_files=extra)
        self.assertTrue(any('检查单甲' in w for w in warns), warns)

    def test_one_bad_link_alongside_valid_link_still_warns(self):
        _, warns, _ = self._run_check(
            '涉及：<a href="4.5 第 1 条">《检查单甲》</a>，另见 <a href="1.1 第 1 条">《检查单甲》</a>。'
        )
        self.assertTrue(any('检查单甲' in w for w in warns), warns)


if __name__ == '__main__':
    unittest.main()
