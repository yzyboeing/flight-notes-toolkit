#!/usr/bin/env bash
# push_all.sh —— 一次把两个仓库都推上去
#
#     私有  flight-theory-notes    笔记正文，固定提交推送
#     公开  flight-notes-toolkit   工具链，**先过包检查与待推提交全范围泄漏扫描才推**
#
# 用法（在笔记库里任意位置，或显式给路径）：
#     push_all.sh [--scan-only] [笔记库路径]
#       --scan-only：只跑公开库包检查与泄漏扫描，不执行 git fetch / git push
#
# 公开仓库的规则（现行规则 硬约束「笔记正文绝不进公开仓库」）：
#   · 真实推送前要求公开库工作区干净（含未跟踪且未忽略文件）、有上游分支且成功 fetch 远端
#   · 推之前先跑包检查（tools/check_package.py，同 GitHub CI），不过就停下
#   · 再跑全范围泄漏扫描：待推提交（@{u}..TARGET）的每个新增/修改文件对象、文件路径、提交说明 + 工作区
#   · 关键词表缺失或为空一律停下报告，不得当作通过
#   · git grep / grep 报错（退出码非 0/1）或待推提交含未扫描二进制文件一律停下报告，不得当作通过
#   · 有命中只报提交/位置与行号，不显示命中内容、不自动改写历史，固定推送已扫描的提交哈希
set -uo pipefail
RED=$'\033[31m'; GRN=$'\033[32m'; YEL=$'\033[33m'; DIM=$'\033[2m'; RST=$'\033[0m'
ok(){ printf '%s✓%s %s\n' "$GRN" "$RST" "$*"; }
no(){ printf '%s✗%s %s\n' "$RED" "$RST" "$*"; }
info(){ printf '%s·%s %s\n' "$DIM" "$RST" "$*"; }
warn(){ printf '%s!%s %s\n' "$YEL" "$RST" "$*"; }

SCAN_ONLY=0
ROOT_ARG=""
while [ $# -gt 0 ]; do
  case "$1" in
    --scan-only) SCAN_ONLY=1 ;;
    -*)
      no "未知参数：$1（用法：push_all.sh [--scan-only] [笔记库路径]）"
      exit 2
      ;;
    *)
      if [ -n "$ROOT_ARG" ]; then
        no "多余的位置参数：$1（用法：push_all.sh [--scan-only] [笔记库路径]）"
        exit 2
      fi
      ROOT_ARG="$1"
      ;;
  esac
  shift
done

SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="${ROOT_ARG:-$(git rev-parse --show-toplevel 2>/dev/null)}"
[ -d "${ROOT:-}/notes_src" ] || { no "找不到笔记库（含 notes_src）"; exit 1; }
ROOT="$(cd "$ROOT" && pwd)"
PUB="$(cd "$SELF_DIR/.." && pwd)"
RC=0

push_fixed() {   # $1=仓库路径  $2=名字  $3=目标提交  $4=远端  $5=远端分支  $6=领先条数
  local r="$1" n="$2" sha="$3" rem="$4" br="$5" ahead="$6"
  if git -C "$r" push -q "$rem" "${sha}:refs/heads/${br}"; then
    ok "$n 已推送 ${ahead} 条（${sha:0:7}） → $(git -C "$r" remote get-url "$rem")"
  else
    no "$n 推送失败（检查网络，或跑 gh auth status）"; RC=1
  fi
}

push_private_notes() {
  local r="$1" n="$2" upstream rem br target ahead
  upstream="$(git -C "$r" rev-parse --abbrev-ref --symbolic-full-name '@{u}' 2>/dev/null || true)"
  if [ -z "$upstream" ]; then
    info "$n 无上游跟踪分支，跳过推送"
    return 0
  fi
  target="$(git -C "$r" rev-parse --verify HEAD 2>/dev/null || true)"
  [ -n "$target" ] || { no "$n 无法解析 HEAD"; RC=1; return 1; }
  ahead="$(git -C "$r" rev-list --count "${upstream}..${target}" 2>/dev/null || echo 0)"
  if [ "$ahead" -eq 0 ]; then info "$n 无待推送提交"; return 0; fi
  rem="${upstream%%/*}"
  br="${upstream#*/}"
  push_fixed "$r" "$n" "$target" "$rem" "$br" "$ahead"
}

# ---------- 1. 公开：工具链前置状态与扫描（任何校验不通过均中止，绝不推送） ----------
TARGET_SHA="$(git -C "$PUB" rev-parse --verify HEAD 2>/dev/null || true)"
if [ -z "$TARGET_SHA" ]; then
  no "工具链无法解析 HEAD，工具链**未推送**"
  exit 1
fi

DIRTY_PUB="$(git -C "$PUB" status --porcelain --untracked-files=all 2>/dev/null || printf '__STATUS_ERR__')"
if [ "$DIRTY_PUB" = "__STATUS_ERR__" ]; then
  no "无法检查工具链工作区状态，工具链**未推送**"
  exit 1
fi
if [ -n "$DIRTY_PUB" ]; then
  if [ "$SCAN_ONLY" -eq 0 ]; then
    no "工具链工作区不干净（含未提交改动或未跟踪文件），工具链**未推送**"
    exit 1
  else
    warn "工具链工作区不干净（仅扫描，不推送）"
  fi
fi

UPSTREAM_REF="$(git -C "$PUB" rev-parse --abbrev-ref --symbolic-full-name '@{u}' 2>/dev/null || true)"
UPSTREAM_REMOTE=""
UPSTREAM_BRANCH=""
UPSTREAM_SHA=""
AHEAD_T=1

if [ "$SCAN_ONLY" -eq 0 ]; then
  LOCAL_BRANCH="$(git -C "$PUB" symbolic-ref --short HEAD 2>/dev/null || true)"
  if [ -z "$LOCAL_BRANCH" ]; then
    no "工具链处于游离 HEAD，拒绝推送"
    exit 1
  fi
  if [ -z "$UPSTREAM_REF" ] || [ "${UPSTREAM_REF#*/}" = "$UPSTREAM_REF" ]; then
    no "工具链未设置上游跟踪分支（@{u}），无法确定待推提交范围，工具链**未推送**"
    exit 1
  fi
  UPSTREAM_REMOTE="${UPSTREAM_REF%%/*}"
  UPSTREAM_BRANCH="${UPSTREAM_REF#*/}"
  if ! git -C "$PUB" fetch -q "$UPSTREAM_REMOTE" 2>/dev/null; then
    no "获取工具链远端 ${UPSTREAM_REMOTE} 失败，无法确定待推提交范围，工具链**未推送**"
    exit 1
  fi
  UPSTREAM_SHA="$(git -C "$PUB" rev-parse --verify '@{u}' 2>/dev/null || true)"
  if [ -z "$UPSTREAM_SHA" ]; then
    no "无法解析工具链上游提交（@{u}），工具链**未推送**"
    exit 1
  fi
  BEHIND_T="$(git -C "$PUB" rev-list --count "${TARGET_SHA}..${UPSTREAM_SHA}" 2>/dev/null || echo -1)"
  if [ "$BEHIND_T" -lt 0 ]; then
    no "无法计算工具链与上游的提交差，工具链**未推送**"
    exit 1
  fi
  if [ "$BEHIND_T" -gt 0 ]; then
    no "工具链落后上游 ${BEHIND_T} 条提交，请先同步再推送"
    exit 1
  fi
  AHEAD_T="$(git -C "$PUB" rev-list --count "${UPSTREAM_SHA}..${TARGET_SHA}" 2>/dev/null || echo -1)"
  if [ "$AHEAD_T" -lt 0 ]; then
    no "无法计算工具链待推提交数，工具链**未推送**"
    exit 1
  fi
else
  if [ -n "$UPSTREAM_REF" ]; then
    UPSTREAM_SHA="$(git -C "$PUB" rev-parse --verify '@{u}' 2>/dev/null || true)"
  elif git -C "$PUB" rev-parse --verify 'origin/main' >/dev/null 2>&1; then
    UPSTREAM_SHA="$(git -C "$PUB" rev-parse --verify 'origin/main' 2>/dev/null || true)"
    warn "工具链未设置上游跟踪分支（@{u}），--scan-only 改以 origin/main 为基准扫描待推提交与工作区（真实推送将中止）"
  else
    warn "工具链未设置上游跟踪分支（@{u}），改为扫描全部本地提交与工作区（真实推送将中止）"
  fi
fi

NEED_PUB_PUSH=0
if [ "$SCAN_ONLY" -eq 0 ] && [ "$AHEAD_T" -eq 0 ]; then
  info "工具链 无待推送提交"
else
  # 包检查（与 GitHub「Package checks」同口径，含 prompt/SKILL.md 是否过期）
  if ! (cd "$PUB" && python3 tools/check_package.py); then
    no "包检查未通过，工具链**未推送**（提示词过期先跑 python3 tools/export_prompt.py 再提交）"
    exit 1
  fi
  ok "包检查通过"

  KW=""
  for c in "$HOME/.leakscan-keywords" "$ROOT/.leakscan-keywords"; do
    [ -f "$c" ] && { KW="$c"; break; }
  done
  if [ -z "$KW" ]; then
    no "找不到泄漏扫描关键词表（~/.leakscan-keywords 或 $ROOT/.leakscan-keywords）"
    warn "按规则：表不存在或为空时停下报告，不得当作通过。工具链**未推送**。"
    exit 1
  fi

  # 模式拼出来而不是写死，否则本脚本自己会被自己扫中
  UPAT="/$(printf 'Users')/|/$(printf 'home')/[a-z]|/$(printf 'sessions')/"

  if ! python3 - "$PUB" "$KW" "$UPAT" "$TARGET_SHA" "$UPSTREAM_SHA" "$SCAN_ONLY" <<'PY'
import os
from pathlib import Path
import subprocess
import sys
import tempfile

pub = Path(sys.argv[1])
kw_path = Path(sys.argv[2])
upat = sys.argv[3]
target_sha = sys.argv[4]
upstream_sha = sys.argv[5]
scan_only = sys.argv[6] == "1"


def fail(msg):
    sys.stdout.write(f"\033[31m✗\033[0m {msg}\n")
    sys.exit(1)


def info(msg):
    sys.stdout.write(f"\033[2m·\033[0m {msg}\n")


def ok(msg):
    sys.stdout.write(f"\033[32m✓\033[0m {msg}\n")


try:
    raw_kw = kw_path.read_text(encoding="utf-8")
except OSError as exc:
    fail(f"无法读取泄漏扫描关键词表（{exc.__class__.__name__}），工具链**未推送**")

kw_lines = [line.strip() for line in raw_kw.splitlines() if line.strip() and not line.lstrip().startswith("#")]
if not kw_lines:
    fail("泄漏扫描关键词表为空（无有效词条），工具链**未推送**")


def run_git(*args, text=True):
    return subprocess.run(
        ["git", "-c", "core.quotePath=false", "-C", str(pub), *args],
        capture_output=True,
        text=text,
        encoding="utf-8" if text else None,
        errors="replace" if text else None,
    )


def grep_text(content, pattern_args, label):
    r = subprocess.run(
        ["grep", "-n", *pattern_args],
        input=content,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    if r.returncode == 0:
        lines = []
        for line in r.stdout.splitlines():
            lineno = line.split(":", 1)[0]
            lines.append(lineno)
        return lines
    if r.returncode == 1:
        return []
    fail(f"泄漏扫描执行失败（{label} grep 退出码 {r.returncode}），工具链**未推送**")


def parse_diff_tree_am(rev):
    r = run_git("diff-tree", "--root", "-r", "--no-commit-id", "-m", "--no-renames", "--diff-filter=AM", "--raw", "-z", rev, text=False)
    if r.returncode != 0:
        fail(f"无法读取提交 {rev[:7]} 的变更文件列表（git diff-tree 退出码 {r.returncode}），工具链**未推送**")
    tokens = r.stdout.split(b"\x00")
    entries = []
    seen = set()
    i = 0
    while i + 1 < len(tokens):
        meta_b = tokens[i]
        path_b = tokens[i + 1]
        i += 2
        if not meta_b:
            continue
        meta = meta_b.decode("utf-8", errors="replace").lstrip(":")
        parts = meta.split()
        if len(parts) < 5:
            continue
        new_mode, new_sha = parts[1], parts[3]
        if new_mode == "160000":
            continue
        path = path_b.decode("utf-8", errors="replace")
        key = (new_sha, path)
        if key not in seen:
            seen.add(key)
            entries.append((new_mode, new_sha, path))
    return entries


def parse_porcelain_paths():
    r = run_git("status", "--porcelain", "--untracked-files=all", "-z", text=False)
    if r.returncode != 0:
        fail(f"无法读取工作区文件列表（git status 退出码 {r.returncode}），工具链**未推送**")
    tokens = r.stdout.split(b"\x00")
    paths = []
    i = 0
    while i < len(tokens):
        rec = tokens[i]
        i += 1
        if len(rec) < 4:
            continue
        status = rec[:2].decode("ascii", errors="replace")
        path = rec[3:].decode("utf-8", errors="replace")
        if status[0] in ("R", "C") and i < len(tokens):
            i += 1
        if "D" not in status:
            paths.append(path)
    return sorted(set(paths))


with tempfile.TemporaryDirectory(prefix="b737-leakscan-") as td:
    os.chmod(td, 0o700)
    clean_kw = Path(td) / "kw.txt"
    fd = os.open(clean_kw, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write("\n".join(kw_lines) + "\n")

    rev_args = ["rev-list", f"{upstream_sha}..{target_sha}"] if upstream_sha else ["rev-list", target_sha]
    rev_res = run_git(*rev_args)
    if rev_res.returncode != 0:
        fail(f"无法列出待扫描提交（git rev-list 退出码 {rev_res.returncode}），工具链**未推送**")
    commits = [c.strip() for c in rev_res.stdout.splitlines() if c.strip()]

    scope_desc = f"待推提交 {len(commits)} 条（{upstream_sha[:7]}..{target_sha[:7]}）及工作区" if upstream_sha else f"本地提交 {len(commits)} 条及工作区"
    info(f"泄漏扫描（{scope_desc}，关键词表 {kw_path}，{len(kw_lines)} 条有效规则）")

    hits = []
    unscanned_binaries = []

    def path_is_sensitive(path_str):
        if grep_text(path_str + "\n", ["-f", str(clean_kw)], "文件路径关键词"):
            return True
        if grep_text(path_str + "\n", ["-E", upat], "文件路径绝对路径"):
            return True
        return False

    for rev in commits:
        short = rev[:7]
        msg_res = run_git("log", "-1", "--format=%B", rev)
        if msg_res.returncode != 0:
            fail(f"无法读取提交说明 {short}（退出码 {msg_res.returncode}），工具链**未推送**")
        msg = msg_res.stdout
        for ln in grep_text(msg, ["-f", str(clean_kw)], f"提交说明 {short} 关键词"):
            hits.append(f"{short}:<提交说明>:{ln}")
        for ln in grep_text(msg, ["-E", upat], f"提交说明 {short} 路径"):
            hits.append(f"{short}:<提交说明>:{ln}")

        entries = parse_diff_tree_am(rev)
        text_paths_all = []
        text_paths_kw = []
        sensitive_paths = set()

        for _, blob_sha, path in entries:
            if path_is_sensitive(path):
                sensitive_paths.add(path)
                hits.append(f"{short}:<文件路径命中，文件名已隐去> (object {blob_sha[:7]})")
            blob = run_git("cat-file", "blob", blob_sha, text=False)
            if blob.returncode != 0:
                fail(f"无法读取对象 {short}:{blob_sha[:7]}（退出码 {blob.returncode}），工具链**未推送**")
            if b"\x00" in blob.stdout:
                shown = "<文件名已隐去>" if path in sensitive_paths else path
                unscanned_binaries.append(f"{short}:{shown}")
            else:
                text_paths_all.append(path)
                if path != "CHANGELOG.md":
                    text_paths_kw.append(path)

        if text_paths_kw:
            r = run_git("grep", "--basic-regexp", "-nIf", str(clean_kw), rev, "--", *text_paths_kw)
            if r.returncode == 0:
                for line in r.stdout.splitlines():
                    parts = line.split(":", 3)
                    if len(parts) >= 3:
                        p_show = "<文件名已隐去>" if parts[1] in sensitive_paths else parts[1]
                        hits.append(f"{short}:{p_show}:{parts[2]}")
            elif r.returncode != 1:
                fail(f"泄漏扫描执行失败（提交 {short} 关键词 git grep 退出码 {r.returncode}），工具链**未推送**")

        if text_paths_all:
            r = run_git("grep", "-nIE", upat, rev, "--", *text_paths_all)
            if r.returncode == 0:
                for line in r.stdout.splitlines():
                    parts = line.split(":", 3)
                    if len(parts) >= 3:
                        p_show = "<文件名已隐去>" if parts[1] in sensitive_paths else parts[1]
                        hits.append(f"{short}:{p_show}:{parts[2]}")
            elif r.returncode != 1:
                fail(f"泄漏扫描执行失败（提交 {short} 路径 git grep 退出码 {r.returncode}），工具链**未推送**")

    # 工作区兜底扫描（--scan-only 必检未提交改动与未跟踪文件；真实推送时工作区已验干净）
    wt_sensitive = set()
    if scan_only:
        for rel in parse_porcelain_paths():
            if path_is_sensitive(rel):
                wt_sensitive.add(rel)
                hits.append("worktree:<文件路径命中，文件名已隐去>")
            fp = pub / rel
            if fp.is_file() and not fp.is_symlink():
                try:
                    raw = fp.read_bytes()
                except OSError as exc:
                    fail(f"无法读取工作区文件（{exc.__class__.__name__}），工具链**未推送**")
                if b"\x00" in raw:
                    shown = "<文件名已隐去>" if rel in wt_sensitive else rel
                    unscanned_binaries.append(f"worktree:{shown}")

    wt_kw = run_git("grep", "--basic-regexp", "--untracked", "-nIf", str(clean_kw))
    if wt_kw.returncode == 0:
        for line in wt_kw.stdout.splitlines():
            parts = line.split(":", 2)
            if len(parts) >= 2 and parts[0] != "CHANGELOG.md":
                p_show = "<文件名已隐去>" if parts[0] in wt_sensitive else parts[0]
                hits.append(f"worktree:{p_show}:{parts[1]}")
    elif wt_kw.returncode != 1:
        fail(f"泄漏扫描执行失败（工作区关键词 git grep 退出码 {wt_kw.returncode}），工具链**未推送**")

    wt_path = run_git("grep", "--untracked", "-nIE", upat)
    if wt_path.returncode == 0:
        for line in wt_path.stdout.splitlines():
            parts = line.split(":", 2)
            if len(parts) >= 2:
                p_show = "<文件名已隐去>" if parts[0] in wt_sensitive else parts[0]
                hits.append(f"worktree:{p_show}:{parts[1]}")
    elif wt_path.returncode != 1:
        fail(f"泄漏扫描执行失败（工作区路径 git grep 退出码 {wt_path.returncode}），工具链**未推送**")

    if unscanned_binaries:
        sys.stdout.write("\033[31m✗\033[0m 待扫描范围含未扫描二进制文件，不能算作已通过，工具链**未推送**：\n")
        for item in sorted(set(unscanned_binaries)):
            sys.stdout.write(f"    {item}\n")
        if hits:
            sys.stdout.write("\033[31m✗\033[0m 同时存在泄漏命中（只列位置与行号，不显示内容）：\n")
            for item in sorted(set(hits)):
                sys.stdout.write(f"    {item}\n")
        sys.exit(1)

    if hits:
        sys.stdout.write("\033[31m✗\033[0m 扫描有命中，工具链**未推送**（只列提交/位置与行号，不显示内容；不自动改写历史）：\n")
        for item in sorted(set(hits)):
            sys.stdout.write(f"    {item}\n")
        sys.exit(1)

    ok(f"泄漏扫描无命中（{scope_desc}）")
PY
  then
    exit 1
  fi
  [ "$SCAN_ONLY" -eq 0 ] && NEED_PUB_PUSH=1
fi

# ---------- 2. 实际推送（均固定推送已校验提交哈希） ----------
if [ "$SCAN_ONLY" -eq 0 ]; then
  push_private_notes "$ROOT" "笔记库（私有）"
  if [ "$NEED_PUB_PUSH" -eq 1 ]; then
    push_fixed "$PUB" "工具链（公开）" "$TARGET_SHA" "$UPSTREAM_REMOTE" "$UPSTREAM_BRANCH" "$AHEAD_T"
  fi
fi
exit $RC
