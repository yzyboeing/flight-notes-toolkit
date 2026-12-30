#!/usr/bin/env python3
"""P0/P1 防错护栏单测：push_all.sh 扫描退出码、check_rules 反自匹配、check_blocks 语法泄漏与 check_src K-S32 报错。"""
import importlib.util
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
TOOLS = ROOT / 'tools'


def _load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    argv = sys.argv
    sys.argv = [path.name]
    try:
        spec.loader.exec_module(mod)
    finally:
        sys.argv = argv
    return mod


class PushAllScanGuardsTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='b737-push-guard-')
        self.base = Path(self.temp.name)
        self.fake_home = self.base / 'empty_home'
        self.fake_home.mkdir()
        self.notes = self.base / 'notes_repo'
        (self.notes / 'notes_src').mkdir(parents=True)
        self.pub = self.base / 'pub_repo'
        (self.pub / 'tools').mkdir(parents=True)
        shutil.copy2(TOOLS / 'push_all.sh', self.pub / 'tools' / 'push_all.sh')
        (self.pub / 'tools' / 'check_package.py').write_text('print("ok")\n', encoding='utf-8')
        (self.pub / 'sample.txt').write_text('clean public text\n', encoding='utf-8')
        self._git('init', '-q')
        self._git('config', 'user.name', 'Test')
        self._git('config', 'user.email', 'test@example.invalid')
        self._git('add', '.')
        self._git('commit', '-qm', 'init')

    def tearDown(self):
        self.temp.cleanup()

    def _git(self, *args):
        subprocess.run(['git', '-C', str(self.pub), *args], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    def _run_push_all(self, *args):
        env = dict(os.environ, HOME=str(self.fake_home))
        return subprocess.run(
            ['bash', str(self.pub / 'tools' / 'push_all.sh'), *args],
            env=env, capture_output=True, text=True, encoding='utf-8', errors='replace',
        )

    def _run_scan(self):
        return self._run_push_all('--scan-only', str(self.notes))

    def _attach_bare_remote(self, repo_path, name):
        bare = self.base / f'{name}_origin.git'
        subprocess.run(['git', 'init', '--bare', '-q', str(bare)], check=True)
        subprocess.run(['git', '-C', str(repo_path), 'remote', 'add', 'origin', str(bare)], check=True)
        branch = subprocess.check_output(['git', '-C', str(repo_path), 'branch', '--show-current'], text=True).strip()
        subprocess.run(['git', '-C', str(repo_path), 'push', '-q', '-u', 'origin', branch], check=True)
        return bare, branch

    def test_clean_repo_passes(self):
        (self.notes / '.leakscan-keywords').write_text('FICTIONAL_PRIVATE_WORD\n', encoding='utf-8')
        res = self._run_scan()
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn('泄漏扫描无命中', res.stdout)

    def test_keyword_hit_blocks_without_printing_secret(self):
        secret = 'FICTIONAL_PRIVATE_WORD_991'
        (self.notes / '.leakscan-keywords').write_text(secret + '\n', encoding='utf-8')
        (self.pub / 'sample.txt').write_text(f'line with {secret}\n', encoding='utf-8')
        res = self._run_scan()
        self.assertNotEqual(res.returncode, 0)
        self.assertIn('sample.txt:1', res.stdout)
        self.assertNotIn(secret, res.stdout + res.stderr)

    def test_local_path_hit_blocks(self):
        (self.notes / '.leakscan-keywords').write_text('FICTIONAL_PRIVATE_WORD\n', encoding='utf-8')
        leaked = '/' + 'Users' + '/alice/repo'
        (self.pub / 'sample.txt').write_text(f'path = {leaked}\n', encoding='utf-8')
        res = self._run_scan()
        self.assertNotEqual(res.returncode, 0)
        self.assertIn('sample.txt:1', res.stdout)

    def test_git_grep_error_is_not_swallowed(self):
        # 无效正则使 git grep 返回非 0/1 退出码（本机常见为 128），必须拦截而不是静默放行
        (self.notes / '.leakscan-keywords').write_text('[unclosed-regex\n', encoding='utf-8')
        res = self._run_scan()
        self.assertNotEqual(res.returncode, 0)
        self.assertIn('泄漏扫描执行失败', res.stdout + res.stderr)
        self.assertNotIn('泄漏扫描无命中', res.stdout)

    def test_missing_keywords_file_blocks(self):
        res = self._run_scan()
        self.assertNotEqual(res.returncode, 0)
        self.assertIn('找不到泄漏扫描关键词表', res.stdout + res.stderr)

    def test_arg_parsing_never_pushes_on_trailing_flag_or_bad_args(self):
        # 给 notes 和 pub 都建真实本地裸远端并领先 1 条提交，断言尾置/重复 --scan-only、未知选项、多余参数均绝不推送
        subprocess.run(['git', '-C', str(self.notes), 'init', '-q'], check=True)
        subprocess.run(['git', '-C', str(self.notes), 'config', 'user.name', 'Test'], check=True)
        subprocess.run(['git', '-C', str(self.notes), 'config', 'user.email', 'test@example.invalid'], check=True)
        (self.notes / 'notes_src' / 'a.md').write_text('v1\n', encoding='utf-8')
        subprocess.run(['git', '-C', str(self.notes), 'add', '.'], check=True)
        subprocess.run(['git', '-C', str(self.notes), 'commit', '-qm', 'init'], check=True)
        notes_bare, notes_br = self._attach_bare_remote(self.notes, 'notes')
        pub_bare, pub_br = self._attach_bare_remote(self.pub, 'pub')

        notes_before = subprocess.check_output(['git', '-C', str(notes_bare), 'rev-parse', notes_br], text=True).strip()
        pub_before = subprocess.check_output(['git', '-C', str(pub_bare), 'rev-parse', pub_br], text=True).strip()

        (self.notes / 'notes_src' / 'a.md').write_text('v2\n', encoding='utf-8')
        subprocess.run(['git', '-C', str(self.notes), 'add', '.'], check=True)
        subprocess.run(['git', '-C', str(self.notes), 'commit', '-qm', 'ahead'], check=True)
        (self.pub / 'sample.txt').write_text('clean public text v2\n', encoding='utf-8')
        self._git('add', '.')
        self._git('commit', '-qm', 'ahead')
        (self.notes / '.leakscan-keywords').write_text('FICTIONAL_PRIVATE_WORD\n', encoding='utf-8')

        for args, expect_rc, expect_text in (
            ([str(self.notes), '--scan-only'], 0, '泄漏扫描无命中'),
            (['--scan-only', str(self.notes), '--scan-only'], 0, '泄漏扫描无命中'),
            ([str(self.notes), '--unknown-flag'], 2, '未知参数'),
            ([str(self.notes), 'extra_pos'], 2, '多余的位置参数'),
        ):
            res = self._run_push_all(*args)
            self.assertEqual(res.returncode, expect_rc, f'args={args}\n{res.stdout}\n{res.stderr}')
            self.assertIn(expect_text, res.stdout + res.stderr)
            self.assertEqual(
                subprocess.check_output(['git', '-C', str(notes_bare), 'rev-parse', notes_br], text=True).strip(),
                notes_before,
                f'notes 远端被意外推送：args={args}',
            )
            self.assertEqual(
                subprocess.check_output(['git', '-C', str(pub_bare), 'rev-parse', pub_br], text=True).strip(),
                pub_before,
                f'pub 远端被意外推送：args={args}',
            )


class CheckerHardeningTests(unittest.TestCase):
    def test_check_rules_excludes_self_from_alltext(self):
        src = (TOOLS / 'check_rules.py').read_text(encoding='utf-8')
        self.assertIn("f != 'check_rules.py'", src)
        res = subprocess.run(
            [sys.executable, str(TOOLS / 'check_rules.py'), '--no-copies'],
            capture_output=True, text=True,
        )
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)

    def test_check_blocks_catches_syntax_leak_in_numbered_section(self):
        cb = _load('check_blocks_guard', TOOLS / 'check_blocks.py')
        clean_body = '# 1.1　示例\n\n### 1. 条目一\n\n正常说明文字。\n'
        errs_ok, _ = cb.check_numbered('1.1 示例.md', clean_body)
        self.assertEqual(errs_ok, [])

        bad_body = '# 1.1　示例\n\n### 1. 条目一\n\n这里漏出了 <code>标签</code>。\n'
        errs_bad, _ = cb.check_numbered('1.1 示例.md', bad_body)
        self.assertTrue(any('语法名' in e for e in errs_bad), errs_bad)

    def test_check_src_ks32_fails_when_punct_rule_crashes(self):
        with tempfile.TemporaryDirectory(prefix='b737-ks32-') as td:
            base = Path(td)
            tdir = base / 'tools'
            pdir = base / 'prompt'
            tdir.mkdir()
            pdir.mkdir()
            shutil.copy2(TOOLS / 'check_src.py', tdir / 'check_src.py')
            shutil.copy2(ROOT / 'prompt' / 'checks.md', pdir / 'checks.md')
            (tdir / 'punct_rule.py').write_text('import sys; sys.exit("punct crashed")\n', encoding='utf-8')
            repo = base / 'repo'
            (repo / 'notes_src' / '1 系统描述').mkdir(parents=True)
            (repo / 'notes_src' / '1 系统描述' / '1.1 示例.md').write_text(
                '---\nid: "1.1"\ntitle_cn: "示例"\naircraft: ["NG", "738"]\nsource: ["FCOM"]\nupdated: "2026-12-29"\n---\n\n# 1.1　示例\n\n### 1. 条目一\n\n正文。\n',
                encoding='utf-8',
            )
            (repo / '成品禁用词.json').write_text('{"words": [], "patterns": []}\n', encoding='utf-8')
            res = subprocess.run(
                [sys.executable, str(tdir / 'check_src.py'), '--src', str(repo / 'notes_src'), '--quiet'],
                capture_output=True, text=True,
            )
            self.assertNotEqual(res.returncode, 0, res.stdout + res.stderr)
            self.assertIn('K-S32 句末标点检查没跑成', res.stdout + res.stderr)


if __name__ == '__main__':
    unittest.main()
