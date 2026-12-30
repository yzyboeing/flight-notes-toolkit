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
        self.assertNotIn(leaked, res.stdout + res.stderr)

    def test_grep_error_blocks_real_push_and_scan_only(self):
        _, _, pub_bare, pub_br = self._init_notes_and_remotes()
        pub_before = self._git_out('rev-parse', pub_br, repo=pub_bare)
        (self.pub / 'sample.txt').write_text('clean v2\n', encoding='utf-8')
        self._git('add', 'sample.txt')
        self._git('commit', '-qm', 'clean v2')
        # 无效正则使 grep 返回退出码 2，必须拦截且远端引用不变
        (self.notes / '.leakscan-keywords').write_text('[unclosed-regex\n', encoding='utf-8')
        for args in (['--scan-only', str(self.notes)], [str(self.notes)]):
            res = self._run_push_all(*args)
            self.assertNotEqual(res.returncode, 0)
            self.assertIn('泄漏扫描执行失败', res.stdout + res.stderr)
            self.assertNotIn('泄漏扫描无命中', res.stdout)
            self.assertEqual(self._git_out('rev-parse', pub_br, repo=pub_bare), pub_before)

    def test_missing_or_empty_keywords_file_blocks(self):
        res = self._run_scan()
        self.assertNotEqual(res.returncode, 0)
        self.assertIn('找不到泄漏扫描关键词表', res.stdout + res.stderr)

        (self.notes / '.leakscan-keywords').write_text('   \r\n# only comment\r\n', encoding='utf-8')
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

    def test_real_push_blocks_commit_msg_filename_and_both_without_echo(self):
        _, _, pub_bare, pub_br = self._init_notes_and_remotes()
        pub_before = self._git_out('rev-parse', pub_br, repo=pub_bare)
        secret = 'MSG_SECRET_ALPHA_882'
        (self.notes / '.leakscan-keywords').write_text(secret + '\n', encoding='utf-8')

        # 1) 提交说明含敏感词
        (self.pub / 'sample.txt').write_text('clean body\n', encoding='utf-8')
        self._git('add', 'sample.txt')
        self._git('commit', '-qm', f'fix note {secret}')
        bad_short = self._git_out('rev-parse', '--short=7', 'HEAD')
        res = self._run_push_all(str(self.notes))
        self.assertNotEqual(res.returncode, 0)
        self.assertIn(f'{bad_short}:<提交说明>:1', res.stdout)
        self.assertNotIn(secret, res.stdout + res.stderr)
        self.assertEqual(self._git_out('rev-parse', pub_br, repo=pub_bare), pub_before)

        # 2) 已提交文件的文件名和正文同时含敏感词：提交扫描与工作区扫描均不得回显敏感词
        self._git('reset', '--hard', '-q', 'HEAD~1')
        fname = f'{secret}_doc.txt'
        (self.pub / fname).write_text(f'body also has {secret}\n', encoding='utf-8')
        self._git('add', fname)
        self._git('commit', '-qm', 'clean msg')
        res_both = self._run_push_all(str(self.notes))
        self.assertNotEqual(res_both.returncode, 0)
        self.assertIn('文件名已隐去', res_both.stdout)
        self.assertNotIn(secret, res_both.stdout + res_both.stderr)
        self.assertEqual(self._git_out('rev-parse', pub_br, repo=pub_bare), pub_before)

    def test_real_push_blocks_lone_cr_without_echoing_secret(self):
        _, _, pub_bare, pub_br = self._init_notes_and_remotes()
        pub_before = self._git_out('rev-parse', pub_br, repo=pub_bare)
        secret = 'CR_SECRET_VALUE_909'
        (self.notes / '.leakscan-keywords').write_text(secret + '\n', encoding='utf-8')

        (self.pub / 'cr.txt').write_bytes(f'ok\nhit {secret}\rnext {secret}: leaked\n'.encode('utf-8'))
        self._git('add', 'cr.txt')
        self._git('commit', '-qm', 'add cr file')

        res = self._run_push_all(str(self.notes))
        self.assertNotEqual(res.returncode, 0)
        self.assertIn('cr.txt:', res.stdout)
        self.assertNotIn(secret, res.stdout + res.stderr)
        self.assertNotIn('leaked', res.stdout + res.stderr)
        self.assertEqual(self._git_out('rev-parse', pub_br, repo=pub_bare), pub_before)

    def test_real_push_blocks_gitattributes_binary_marked_text(self):
        _, _, pub_bare, pub_br = self._init_notes_and_remotes()
        pub_before = self._git_out('rev-parse', pub_br, repo=pub_bare)
        secret = 'ATTR_BINARY_SECRET_551'
        (self.notes / '.leakscan-keywords').write_text(secret + '\n', encoding='utf-8')

        (self.pub / '.gitattributes').write_text('*.txt binary\n', encoding='utf-8')
        (self.pub / 'masked.txt').write_text(f'plain text {secret}\n', encoding='utf-8')
        self._git('add', '.gitattributes', 'masked.txt')
        self._git('commit', '-qm', 'mark txt binary')
        bad_short = self._git_out('rev-parse', '--short=7', 'HEAD')

        res = self._run_push_all(str(self.notes))
        self.assertNotEqual(res.returncode, 0)
        self.assertIn(f'{bad_short}:masked.txt:1', res.stdout)
        self.assertNotIn(secret, res.stdout + res.stderr)
        self.assertEqual(self._git_out('rev-parse', pub_br, repo=pub_bare), pub_before)

    def test_real_push_blocks_symlink_and_typechange_to_local_path(self):
        _, _, pub_bare, pub_br = self._init_notes_and_remotes()
        pub_before = self._git_out('rev-parse', pub_br, repo=pub_bare)
        (self.notes / '.leakscan-keywords').write_text('FICTIONAL_PRIVATE_WORD\n', encoding='utf-8')
        leaked_target = '/' + 'Users' + '/alice/private_doc'

        # 1) 新增指向本机路径的符号链接
        os.symlink(leaked_target, self.pub / 'bad_link')
        self._git('add', 'bad_link')
        self._git('commit', '-qm', 'add symlink')
        res_link = self._run_push_all(str(self.notes))
        self.assertNotEqual(res_link.returncode, 0)
        self.assertIn('bad_link:1', res_link.stdout)
        self.assertNotIn(leaked_target, res_link.stdout + res_link.stderr)
        self.assertEqual(self._git_out('rev-parse', pub_br, repo=pub_bare), pub_before)

        # 2) 普通文件改成符号链接（diff-filter=T）
        self._git('reset', '--hard', '-q', 'HEAD~1')
        (self.pub / 'sample.txt').unlink()
        os.symlink(leaked_target, self.pub / 'sample.txt')
        self._git('add', 'sample.txt')
        self._git('commit', '-qm', 'typechange file to symlink')
        tc_short = self._git_out('rev-parse', '--short=7', 'HEAD')
        res_tc = self._run_push_all(str(self.notes))
        self.assertNotEqual(res_tc.returncode, 0)
        self.assertIn(f'{tc_short}:sample.txt:1', res_tc.stdout)
        self.assertNotIn(leaked_target, res_tc.stdout + res_tc.stderr)
        self.assertEqual(self._git_out('rev-parse', pub_br, repo=pub_bare), pub_before)

    def test_real_push_blocks_binary_and_gbk_non_utf8_files(self):
        _, _, pub_bare, pub_br = self._init_notes_and_remotes()
        pub_before = self._git_out('rev-parse', pub_br, repo=pub_bare)
        (self.notes / '.leakscan-keywords').write_text('秘密词条\n', encoding='utf-8')

        # 1) 含 NUL 的二进制文件
        (self.pub / 'payload.bin').write_bytes(b'\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR')
        self._git('add', 'payload.bin')
        self._git('commit', '-qm', 'add binary')
        bin_short = self._git_out('rev-parse', '--short=7', 'HEAD')
        res_bin = self._run_push_all(str(self.notes))
        self.assertNotEqual(res_bin.returncode, 0)
        self.assertIn('二进制文件未扫描', res_bin.stdout)
        self.assertIn(f'{bin_short}:payload.bin', res_bin.stdout)
        self.assertEqual(self._git_out('rev-parse', pub_br, repo=pub_bare), pub_before)

        # 2) GBK 编码文件（无 NUL，但非 UTF-8）必须阻断，不得 replace 乱码后漏过
        self._git('reset', '--hard', '-q', 'HEAD~1')
        (self.pub / 'gbk.txt').write_bytes('包含秘密词条的中文文本\n'.encode('gbk'))
        self._git('add', 'gbk.txt')
        self._git('commit', '-qm', 'add gbk')
        gbk_short = self._git_out('rev-parse', '--short=7', 'HEAD')
        res_gbk = self._run_push_all(str(self.notes))
        self.assertNotEqual(res_gbk.returncode, 0)
        self.assertIn('非 UTF-8 编码', res_gbk.stdout)
        self.assertIn(f'{gbk_short}:gbk.txt', res_gbk.stdout)
        self.assertNotIn('秘密词条', res_gbk.stdout + res_gbk.stderr)
        self.assertEqual(self._git_out('rev-parse', pub_br, repo=pub_bare), pub_before)

    def test_real_push_blocks_leak_inside_merge_commit_branch(self):
        _, _, pub_bare, pub_br = self._init_notes_and_remotes()
        pub_before = self._git_out('rev-parse', pub_br, repo=pub_bare)
        secret = 'MERGE_SIDE_SECRET_412'
        (self.notes / '.leakscan-keywords').write_text(secret + '\n', encoding='utf-8')

        self._git('checkout', '-qb', 'side')
        (self.pub / 'side.txt').write_text(f'leak {secret}\n', encoding='utf-8')
        self._git('add', 'side.txt')
        self._git('commit', '-qm', 'side leak')
        side_short = self._git_out('rev-parse', '--short=7', 'HEAD')
        (self.pub / 'side.txt').unlink()
        self._git('rm', '-q', 'side.txt')
        self._git('commit', '-qm', 'side cleanup')
        self._git('checkout', '-q', pub_br)
        self._git('merge', '--no-ff', '-qm', 'merge side', 'side')

        res = self._run_push_all(str(self.notes))
        self.assertNotEqual(res.returncode, 0)
        self.assertIn(f'{side_short}:side.txt:1', res.stdout)
        self.assertNotIn(secret, res.stdout + res.stderr)
        self.assertEqual(self._git_out('rev-parse', pub_br, repo=pub_bare), pub_before)

    def test_real_push_blocks_dirty_tree_and_scan_only_handles_deleted_file(self):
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

        # 2) 工作区已删除文件：真实推送中止，--scan-only 标脏但不崩溃
        (self.pub / 'untracked_scratch.txt').unlink()
        (self.pub / 'sample.txt').unlink()
        res_del_push = self._run_push_all(str(self.notes))
        self.assertNotEqual(res_del_push.returncode, 0)
        self.assertIn('工作区不干净', res_del_push.stdout)
        self.assertEqual(self._git_out('rev-parse', pub_br, repo=pub_bare), pub_before)

        res_del_scan = self._run_push_all('--scan-only', str(self.notes))
        self.assertEqual(res_del_scan.returncode, 0, res_del_scan.stdout + res_del_scan.stderr)
        self.assertIn('工作区不干净', res_del_scan.stdout)

    def test_real_push_blocks_missing_upstream_detached_behind_fetch_fail_and_kw(self):
        (self.notes / '.leakscan-keywords').write_text('FICTIONAL_PRIVATE_WORD\n', encoding='utf-8')
        # 1) 无上游分支
        res_no_up = self._run_push_all(str(self.notes))
        self.assertNotEqual(res_no_up.returncode, 0)
        self.assertIn('未设置上游跟踪分支', res_no_up.stdout)

        # 2) 游离 HEAD
        _, _, pub_bare, pub_br = self._init_notes_and_remotes()
        pub_before = self._git_out('rev-parse', pub_br, repo=pub_bare)
        self._git('checkout', '--detach', '-q', 'HEAD')
        res_det = self._run_push_all(str(self.notes))
        self.assertNotEqual(res_det.returncode, 0)
        self.assertIn('游离 HEAD', res_det.stdout)
        self.assertEqual(self._git_out('rev-parse', pub_br, repo=pub_bare), pub_before)
        self._git('checkout', '-q', pub_br)

        # 3) 远端领先（落后上游）
        other = self.base / 'other_clone'
        subprocess.run(['git', 'clone', '-q', str(pub_bare), str(other)], check=True)
        self._git('config', 'user.name', 'Other', repo=other)
        self._git('config', 'user.email', 'other@example.invalid', repo=other)
        (other / 'sample.txt').write_text('remote ahead\n', encoding='utf-8')
        self._git('add', 'sample.txt', repo=other)
        self._git('commit', '-qm', 'remote ahead', repo=other)
        self._git('push', '-q', 'origin', pub_br, repo=other)
        remote_head = self._git_out('rev-parse', pub_br, repo=pub_bare)
        res_behind = self._run_push_all(str(self.notes))
        self.assertNotEqual(res_behind.returncode, 0)
        self.assertIn('落后上游', res_behind.stdout)
        self.assertEqual(self._git_out('rev-parse', pub_br, repo=pub_bare), remote_head)

        # 4) 远端不可达导致 fetch 失败
        self._git('pull', '--ff-only', '-q', 'origin', pub_br)
        (self.pub / 'sample.txt').write_text('clean v2\n', encoding='utf-8')
        self._git('add', 'sample.txt')
        self._git('commit', '-qm', 'clean v2')
        shutil.rmtree(pub_bare)
        res_fetch_fail = self._run_push_all(str(self.notes))
        self.assertNotEqual(res_fetch_fail.returncode, 0)
        self.assertIn('获取工具链远端', res_fetch_fail.stdout)

        # 5) 恢复远端，测试缺/空关键词表中止且远端引用不变
        subprocess.run(['git', 'init', '--bare', '-q', str(pub_bare)], check=True)
        self._git('push', '-q', 'origin', f'HEAD~1:refs/heads/{pub_br}')
        pub_before = self._git_out('rev-parse', pub_br, repo=pub_bare)
        (self.notes / '.leakscan-keywords').unlink()
        res_no_kw = self._run_push_all(str(self.notes))
        self.assertNotEqual(res_no_kw.returncode, 0)
        self.assertIn('找不到泄漏扫描关键词表', res_no_kw.stdout)
        self.assertEqual(self._git_out('rev-parse', pub_br, repo=pub_bare), pub_before)

        (self.notes / '.leakscan-keywords').write_text('\r\n# comment only\r\n', encoding='utf-8')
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
