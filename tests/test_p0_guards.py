#!/usr/bin/env python3
"""P0/P1 防错护栏单测：push_all.sh 待推提交全范围扫描与裸远端验证、check_rules 反自匹配、check_blocks 语法泄漏与 check_src K-S32 报错。"""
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

    def _git(self, *args, repo=None):
        target = repo or self.pub
        subprocess.run(['git', '-C', str(target), *args], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    def _git_out(self, *args, repo=None):
        target = repo or self.pub
        return subprocess.check_output(['git', '-C', str(target), *args], text=True).strip()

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
        self._git('remote', 'add', 'origin', str(bare), repo=repo_path)
        branch = self._git_out('branch', '--show-current', repo=repo_path)
        self._git('push', '-q', '-u', 'origin', branch, repo=repo_path)
        return bare, branch

    def _init_notes_and_remotes(self):
        self._git('init', '-q', repo=self.notes)
        self._git('config', 'user.name', 'Test', repo=self.notes)
        self._git('config', 'user.email', 'test@example.invalid', repo=self.notes)
        (self.notes / 'notes_src' / 'a.md').write_text('v1\n', encoding='utf-8')
        self._git('add', '.', repo=self.notes)
        self._git('commit', '-qm', 'init', repo=self.notes)
        notes_bare, notes_br = self._attach_bare_remote(self.notes, 'notes')
        pub_bare, pub_br = self._attach_bare_remote(self.pub, 'pub')
        return notes_bare, notes_br, pub_bare, pub_br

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
        # 无效正则使 grep / git grep 返回非 0/1 退出码，必须拦截而不是静默放行
        (self.notes / '.leakscan-keywords').write_text('[unclosed-regex\n', encoding='utf-8')
        res = self._run_scan()
        self.assertNotEqual(res.returncode, 0)
        self.assertIn('泄漏扫描执行失败', res.stdout + res.stderr)
        self.assertNotIn('泄漏扫描无命中', res.stdout)

    def test_missing_or_empty_keywords_file_blocks(self):
        res = self._run_scan()
        self.assertNotEqual(res.returncode, 0)
        self.assertIn('找不到泄漏扫描关键词表', res.stdout + res.stderr)

        (self.notes / '.leakscan-keywords').write_text('   \n# only comment\n', encoding='utf-8')
        res_empty = self._run_scan()
        self.assertNotEqual(res_empty.returncode, 0)
        self.assertIn('关键词表为空', res_empty.stdout + res_empty.stderr)

    def test_arg_parsing_never_pushes_on_trailing_flag_or_bad_args(self):
        notes_bare, notes_br, pub_bare, pub_br = self._init_notes_and_remotes()
        notes_before = self._git_out('rev-parse', notes_br, repo=notes_bare)
        pub_before = self._git_out('rev-parse', pub_br, repo=pub_bare)

        (self.notes / 'notes_src' / 'a.md').write_text('v2\n', encoding='utf-8')
        self._git('add', '.', repo=self.notes)
        self._git('commit', '-qm', 'ahead', repo=self.notes)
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
            self.assertEqual(self._git_out('rev-parse', notes_br, repo=notes_bare), notes_before)
            self.assertEqual(self._git_out('rev-parse', pub_br, repo=pub_bare), pub_before)

    def test_real_push_clean_commit_pushes_exact_sha(self):
        notes_bare, notes_br, pub_bare, pub_br = self._init_notes_and_remotes()
        (self.notes / 'notes_src' / 'a.md').write_text('v2\n', encoding='utf-8')
        self._git('add', '.', repo=self.notes)
        self._git('commit', '-qm', 'notes clean', repo=self.notes)
        (self.pub / 'sample.txt').write_text('clean public v2\n', encoding='utf-8')
        self._git('add', '.')
        self._git('commit', '-qm', 'pub clean')
        (self.notes / '.leakscan-keywords').write_text('FICTIONAL_PRIVATE_WORD\n', encoding='utf-8')

        notes_head = self._git_out('rev-parse', 'HEAD', repo=self.notes)
        pub_head = self._git_out('rev-parse', 'HEAD')

        res = self._run_push_all(str(self.notes))
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertIn('泄漏扫描无命中', res.stdout)
        self.assertEqual(self._git_out('rev-parse', notes_br, repo=notes_bare), notes_head)
        self.assertEqual(self._git_out('rev-parse', pub_br, repo=pub_bare), pub_head)

    def test_real_push_blocks_intermediate_leak_deleted_later(self):
        notes_bare, notes_br, pub_bare, pub_br = self._init_notes_and_remotes()
        pub_before = self._git_out('rev-parse', pub_br, repo=pub_bare)
        notes_before = self._git_out('rev-parse', notes_br, repo=notes_bare)

        secret = 'INTERMEDIATE_SECRET_TOKEN_737'
        (self.notes / '.leakscan-keywords').write_text(secret + '\n', encoding='utf-8')
        (self.pub / 'ephemeral.txt').write_text(f'oops {secret}\n', encoding='utf-8')
        self._git('add', 'ephemeral.txt')
        self._git('commit', '-qm', 'add temp')
        bad_short = self._git_out('rev-parse', '--short=7', 'HEAD')
        (self.pub / 'ephemeral.txt').unlink()
        self._git('rm', '-q', 'ephemeral.txt')
        self._git('commit', '-qm', 'remove temp')

        res = self._run_push_all(str(self.notes))
        self.assertNotEqual(res.returncode, 0)
        self.assertIn(f'{bad_short}:ephemeral.txt:1', res.stdout)
        self.assertNotIn(secret, res.stdout + res.stderr)
        self.assertEqual(self._git_out('rev-parse', pub_br, repo=pub_bare), pub_before)
        self.assertEqual(self._git_out('rev-parse', notes_br, repo=notes_bare), notes_before)

    def test_real_push_blocks_commit_message_and_filename_leaks(self):
        _, _, pub_bare, pub_br = self._init_notes_and_remotes()
        pub_before = self._git_out('rev-parse', pub_br, repo=pub_bare)
        secret = 'MSG_SECRET_ALPHA_882'
        (self.notes / '.leakscan-keywords').write_text(secret + '\n', encoding='utf-8')

        (self.pub / 'sample.txt').write_text('clean body\n', encoding='utf-8')
        self._git('add', 'sample.txt')
        self._git('commit', '-qm', f'fix note {secret}')
        bad_short = self._git_out('rev-parse', '--short=7', 'HEAD')

        res = self._run_push_all(str(self.notes))
        self.assertNotEqual(res.returncode, 0)
        self.assertIn(f'{bad_short}:<提交说明>:1', res.stdout)
        self.assertNotIn(secret, res.stdout + res.stderr)
        self.assertEqual(self._git_out('rev-parse', pub_br, repo=pub_bare), pub_before)

        # 文件名含敏感词亦拦截且不回显文件名中的敏感词
        self._git('reset', '--hard', '-q', 'HEAD~1')
        fname = f'{secret}_doc.txt'
        (self.pub / fname).write_text('clean body only\n', encoding='utf-8')
        self._git('add', fname)
        self._git('commit', '-qm', 'clean msg')
        res_fn = self._run_push_all(str(self.notes))
        self.assertNotEqual(res_fn.returncode, 0)
        self.assertIn('文件路径命中', res_fn.stdout)
        self.assertNotIn(secret, res_fn.stdout + res_fn.stderr)
        self.assertEqual(self._git_out('rev-parse', pub_br, repo=pub_bare), pub_before)

    def test_real_push_blocks_unscanned_binary_file(self):
        _, _, pub_bare, pub_br = self._init_notes_and_remotes()
        pub_before = self._git_out('rev-parse', pub_br, repo=pub_bare)
        (self.notes / '.leakscan-keywords').write_text('FICTIONAL_PRIVATE_WORD\n', encoding='utf-8')

        (self.pub / 'payload.bin').write_bytes(b'\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR')
        self._git('add', 'payload.bin')
        self._git('commit', '-qm', 'add binary')
        bin_short = self._git_out('rev-parse', '--short=7', 'HEAD')

        res = self._run_push_all(str(self.notes))
        self.assertNotEqual(res.returncode, 0)
        self.assertIn('未扫描二进制文件', res.stdout)
        self.assertIn(f'{bin_short}:payload.bin', res.stdout)
        self.assertEqual(self._git_out('rev-parse', pub_br, repo=pub_bare), pub_before)

    def test_real_push_blocks_dirty_tree_while_scan_only_warns(self):
        _, _, pub_bare, pub_br = self._init_notes_and_remotes()
        pub_before = self._git_out('rev-parse', pub_br, repo=pub_bare)
        (self.notes / '.leakscan-keywords').write_text('FICTIONAL_PRIVATE_WORD\n', encoding='utf-8')
        (self.pub / 'sample.txt').write_text('clean v2\n', encoding='utf-8')
        self._git('add', 'sample.txt')
        self._git('commit', '-qm', 'clean v2')

        # 1) 未跟踪且未忽略的文件
        (self.pub / 'untracked_scratch.txt').write_text('clean scratch\n', encoding='utf-8')
        res_push = self._run_push_all(str(self.notes))
        self.assertNotEqual(res_push.returncode, 0)
        self.assertIn('工作区不干净', res_push.stdout)
        self.assertEqual(self._git_out('rev-parse', pub_br, repo=pub_bare), pub_before)

        res_scan = self._run_push_all('--scan-only', str(self.notes))
        self.assertEqual(res_scan.returncode, 0, res_scan.stdout + res_scan.stderr)
        self.assertIn('工作区不干净', res_scan.stdout)
        self.assertEqual(self._git_out('rev-parse', pub_br, repo=pub_bare), pub_before)

        # 2) 已跟踪文件的未提交修改
        (self.pub / 'untracked_scratch.txt').unlink()
        (self.pub / 'sample.txt').write_text('dirty tracked edit\n', encoding='utf-8')
        res_push2 = self._run_push_all(str(self.notes))
        self.assertNotEqual(res_push2.returncode, 0)
        self.assertIn('工作区不干净', res_push2.stdout)
        self.assertEqual(self._git_out('rev-parse', pub_br, repo=pub_bare), pub_before)

    def test_real_push_blocks_missing_upstream_broken_remote_and_missing_keywords(self):
        (self.notes / '.leakscan-keywords').write_text('FICTIONAL_PRIVATE_WORD\n', encoding='utf-8')
        # 1) 无上游分支
        res_no_up = self._run_push_all(str(self.notes))
        self.assertNotEqual(res_no_up.returncode, 0)
        self.assertIn('未设置上游跟踪分支', res_no_up.stdout)

        # 2) 建好远端后删掉裸远端模拟 fetch 失败
        _, _, pub_bare, pub_br = self._init_notes_and_remotes()
        (self.pub / 'sample.txt').write_text('clean v2\n', encoding='utf-8')
        self._git('add', 'sample.txt')
        self._git('commit', '-qm', 'clean v2')
        shutil.rmtree(pub_bare)
        res_fetch_fail = self._run_push_all(str(self.notes))
        self.assertNotEqual(res_fetch_fail.returncode, 0)
        self.assertIn('获取工具链远端', res_fetch_fail.stdout)

        # 3) 恢复远端，测试缺关键词表中止且远端引用不变
        subprocess.run(['git', 'init', '--bare', '-q', str(pub_bare)], check=True)
        self._git('push', '-q', 'origin', f'HEAD~1:refs/heads/{pub_br}')
        pub_before = self._git_out('rev-parse', pub_br, repo=pub_bare)
        (self.notes / '.leakscan-keywords').unlink()
        res_no_kw = self._run_push_all(str(self.notes))
        self.assertNotEqual(res_no_kw.returncode, 0)
        self.assertIn('找不到泄漏扫描关键词表', res_no_kw.stdout)
        self.assertEqual(self._git_out('rev-parse', pub_br, repo=pub_bare), pub_before)

        # 4) 空关键词表亦中止且远端引用不变
        (self.notes / '.leakscan-keywords').write_text('\n# comment only\n', encoding='utf-8')
        res_empty_kw = self._run_push_all(str(self.notes))
        self.assertNotEqual(res_empty_kw.returncode, 0)
        self.assertIn('关键词表为空', res_empty_kw.stdout)
        self.assertEqual(self._git_out('rev-parse', pub_br, repo=pub_bare), pub_before)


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
