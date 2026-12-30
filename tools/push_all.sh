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
#   · 真实推送前要求公开库工作区干净（含未跟踪且未忽略文件）、非游离 HEAD、有上游分支且成功 fetch 远端
#   · 推之前先跑包检查（tools/check_package.py，同 GitHub CI），不过就停下
#   · 再跑全范围逐对象/逐文件泄漏扫描（不依赖 git grep -I，不受 .gitattributes binary 跳过）：
#       - 待推提交（@{u}..TARGET）的每个新增/修改/类型变更（AMT）对象、符号链接目标、文件路径与提交说明
#       - 工作区全部受管与未跟踪非忽略文件及符号链接
#   · 关键词表按与 check_package.py 相同口径解析（去首尾空白与行尾 \r、忽略 # 注释行，故关键词不得以 # 开头）；缺失或为空一律中止
#   · 严格按 UTF-8 解码：含 NUL、非 UTF-8 编码、子模块（160000）、对象不可读或 grep 报错一律中止
#   · 历史未改二进制文件不挡推送但显式列为「未扫描」
#   · 有命中只报提交/对象短号/位置与纯数字行号，隐去敏感文件名，不回显任何正文、不自动改写历史，固定推送已扫描提交哈希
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
import hashlib
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

pub = Path(sys.argv[1])
kw_path = Path(sys.argv[2])
upat = sys.argv[3]
target_sha = sys.argv[4]
upstream_sha = sys.argv[5]
scan_only = sys.argv[6] == "1"

LINE_NUM_RE = re.compile(r"^(\d+):")


def fail(msg):
    sys.stdout.write(f"\033[31m✗\033[0m {msg}\n")
    sys.exit(1)


def info(msg):
    sys.stdout.write(f"\033[2m·\033[0m {msg}\n")


def ok(msg):
    sys.stdout.write(f"\033[32m✓\033[0m {msg}\n")


def choose_utf8_env():
    env = dict(os.environ)
    for loc in ("C.UTF-8", "en_US.UTF-8", "UTF-8"):
        probe = subprocess.run(
            ["grep", "-a", "-n", "-G", "-e", "a"],
            input=b"a\n",
            env={**env, "LC_ALL": loc, "LANG": loc},
            capture_output=True,
        )
        if probe.returncode == 0 and b"invalid" not in probe.stderr.lower():
            env["LC_ALL"] = loc
            env["LANG"] = loc
            return env
    env["LC_ALL"] = "C.UTF-8"
    env["LANG"] = "C.UTF-8"
    return env


GREP_ENV = choose_utf8_env()

try:
    raw_kw = kw_path.read_bytes().decode("utf-8")
except UnicodeDecodeError:
    fail("泄漏扫描关键词表不是有效 UTF-8 编码，工具链**未推送**")
except OSError as exc:
    fail(f"无法读取泄漏扫描关键词表（{exc.__class__.__name__}），工具链**未推送**")

# 与 check_package.py 保持一致：去首尾空白与行尾 \r，忽略空行及 # 注释行（故关键词不得以 # 开头）
kw_lines = []
for raw_line in raw_kw.split("\n"):
    cleaned = raw_line.rstrip("\r").strip()
    if cleaned and not cleaned.startswith("#"):
        kw_lines.append(cleaned)
if not kw_lines:
    fail("泄漏扫描关键词表为空（无有效词条），工具链**未推送**")


def run_git(*args, text=True):
    return subprocess.run(
        ["git", "-c", "core.quotePath=false", "-C", str(pub), *args],
        capture_output=True,
        text=text,
        encoding="utf-8" if text else None,
        errors="strict" if text else None,
    )


def grep_lines(text_str, pattern_args, label):
    # 规范化行尾（含孤立 \r）后以 \n 逐行解析，绝不回显正文，也避免 splitlines() 拆分孤立 \r 造成内容泄漏
    normalized = text_str.replace("\r\n", "\n").replace("\r", "\n")
    if normalized and not normalized.endswith("\n"):
        normalized += "\n"
    r = subprocess.run(
        ["grep", "-a", "-n", *pattern_args],
        input=normalized.encode("utf-8"),
        env=GREP_ENV,
        capture_output=True,
    )
    if r.returncode == 0:
        out = r.stdout.decode("utf-8", errors="replace")
        nums = []
        for row in out.split("\n"):
            if not row:
                continue
            m = LINE_NUM_RE.match(row)
            if m:
                nums.append(m.group(1))
        # 退出码为 0（确认命中）即使解析不出行号也必须按命中阻断
        return nums if nums else ["?"]
    if r.returncode == 1:
        return []
    fail(f"泄漏扫描执行失败（{label} grep 退出码 {r.returncode}），工具链**未推送**")


def parse_diff_tree_amt(rev):
    r = run_git(
        "diff-tree", "--root", "-r", "--no-commit-id", "-m",
        "--no-renames", "--diff-filter=AMT", "--raw", "-z", rev,
        text=False,
    )
    if r.returncode != 0:
        fail(f"无法读取提交 {rev[:7]} 的变更对象（git diff-tree 退出码 {r.returncode}），工具链**未推送**")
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
        meta = meta_b.decode("ascii", errors="replace").lstrip(":")
        parts = meta.split()
        if len(parts) < 5:
            continue
        new_mode, new_sha = parts[1], parts[3]
        try:
            path = path_b.decode("utf-8")
        except UnicodeDecodeError:
            path = None
        key = (new_mode, new_sha, path_b)
        if key not in seen:
            seen.add(key)
            entries.append((new_mode, new_sha, path, path_b))
    return entries


def parse_dirty_paths():
    r = run_git("status", "--porcelain", "--untracked-files=all", "-z", text=False)
    if r.returncode != 0:
        fail(f"无法读取工作区状态（git status 退出码 {r.returncode}），工具链**未推送**")
    tokens = r.stdout.split(b"\x00")
    dirty = set()
    i = 0
    while i < len(tokens):
        rec = tokens[i]
        i += 1
        if len(rec) < 4:
            continue
        status = rec[:2].decode("ascii", errors="replace")
        path_b = rec[3:]
        if status[0] in ("R", "C") and i < len(tokens):
            i += 1
        dirty.add(path_b)
    return dirty


def list_worktree_entries():
    # 受管条目（含 mode 与 sha，以便识别子模块 160000）+ 未跟踪非忽略文件
    stage = run_git("ls-files", "--stage", "-z", text=False)
    if stage.returncode != 0:
        fail(f"无法读取受管文件清单（git ls-files 退出码 {stage.returncode}），工具链**未推送**")
    staged_modes = {}
    staged_shas = {}
    for rec in stage.stdout.split(b"\x00"):
        if not rec or b"\t" not in rec:
            continue
        meta_b, path_b = rec.split(b"\t", 1)
        parts = meta_b.decode("ascii", errors="replace").split()
        if len(parts) >= 2:
            staged_modes[path_b] = parts[0]
            staged_shas[path_b] = parts[1]

    others = run_git("ls-files", "--others", "--exclude-standard", "-z", text=False)
    if others.returncode != 0:
        fail(f"无法读取未跟踪文件清单（git ls-files 退出码 {others.returncode}），工具链**未推送**")
    all_paths = set(staged_modes.keys())
    for rec in others.stdout.split(b"\x00"):
        if rec:
            all_paths.add(rec)
    return sorted(all_paths), staged_modes, staged_shas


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
    commits = [c.strip() for c in rev_res.stdout.split("\n") if c.strip()]

    scope_desc = (
        f"待推提交 {len(commits)} 条（{upstream_sha[:7]}..{target_sha[:7]}）及工作区"
        if upstream_sha
        else f"本地提交 {len(commits)} 条及工作区"
    )
    info(f"泄漏扫描（{scope_desc}，关键词表 {kw_path}，{len(kw_lines)} 条有效规则）")

    hits = []
    unscannable = []
    historical_binaries = []
    path_sens_cache = {}

    def is_path_sensitive(path_str):
        if path_str in path_sens_cache:
            return path_sens_cache[path_str]
        sens = bool(
            grep_lines(path_str, ["-G", "-f", str(clean_kw)], "文件路径关键词")
            or grep_lines(path_str, ["-E", upat], "文件路径绝对路径")
        )
        path_sens_cache[path_str] = sens
        return sens

    def safe_path_label(path_str, obj_short):
        if path_str is None:
            return f"<非UTF-8路径:{obj_short}>"
        if is_path_sensitive(path_str):
            return f"<文件名已隐去:{obj_short}>"
        return path_str

    def scan_utf8_text(text_str, prefix, path_str, obj_short, is_changelog=False):
        label = safe_path_label(path_str, obj_short)
        if not is_changelog:
            for ln in grep_lines(text_str, ["-G", "-f", str(clean_kw)], f"{prefix} 关键词"):
                hits.append(f"{prefix}:{label}:{ln}")
        for ln in grep_lines(text_str, ["-E", upat], f"{prefix} 路径"):
            hits.append(f"{prefix}:{label}:{ln}")

    # ---------- 1) 逐提交扫描：提交说明 + 新增/修改/类型变更对象（含符号链接） ----------
    for rev in commits:
        short = rev[:7]
        msg_res = run_git("log", "-1", "--format=%B", rev, text=False)
        if msg_res.returncode != 0:
            fail(f"无法读取提交说明 {short}（退出码 {msg_res.returncode}），工具链**未推送**")
        try:
            msg = msg_res.stdout.decode("utf-8")
        except UnicodeDecodeError:
            unscannable.append(f"{short}:<提交说明>（非 UTF-8 编码，无法扫描）")
        else:
            for ln in grep_lines(msg, ["-G", "-f", str(clean_kw)], f"提交说明 {short} 关键词"):
                hits.append(f"{short}:<提交说明>:{ln}")
            for ln in grep_lines(msg, ["-E", upat], f"提交说明 {short} 路径"):
                hits.append(f"{short}:<提交说明>:{ln}")

        for new_mode, new_sha, path, path_b in parse_diff_tree_amt(rev):
            obj_short = new_sha[:7]
            if path is None:
                unscannable.append(f"{short}:<非UTF-8路径:{obj_short}>（路径编码无法扫描）")
            elif is_path_sensitive(path):
                hits.append(f"{short}:<文件路径命中，文件名已隐去:{obj_short}>")

            if new_mode == "160000":
                unscannable.append(f"{short}:{safe_path_label(path, obj_short)}（子模块未扫描）")
                continue

            blob = run_git("cat-file", "blob", new_sha, text=False)
            if blob.returncode != 0:
                fail(f"无法读取对象 {short}:{obj_short}（退出码 {blob.returncode}），工具链**未推送**")
            raw = blob.stdout
            if b"\x00" in raw:
                unscannable.append(f"{short}:{safe_path_label(path, obj_short)}（二进制文件未扫描）")
                continue
            try:
                content = raw.decode("utf-8")
            except UnicodeDecodeError:
                unscannable.append(f"{short}:{safe_path_label(path, obj_short)}（非 UTF-8 编码，无法扫描）")
                continue

            scan_utf8_text(
                content,
                short,
                path,
                obj_short,
                is_changelog=(path == "CHANGELOG.md" and new_mode != "120000"),
            )

    # ---------- 2) 工作区统一逐文件扫描（不受 .gitattributes binary 影响，含符号链接目标） ----------
    dirty_paths = parse_dirty_paths()
    all_wt_paths, staged_modes, staged_shas = list_worktree_entries()

    for path_b in all_wt_paths:
        is_dirty = path_b in dirty_paths
        try:
            path = path_b.decode("utf-8")
        except UnicodeDecodeError:
            path = None
        obj_short = (staged_shas.get(path_b) or hashlib.sha256(path_b).hexdigest())[:7]

        if path is None:
            unscannable.append(f"worktree:<非UTF-8路径:{obj_short}>（路径编码无法扫描）")
            continue

        if is_path_sensitive(path):
            hits.append(f"worktree:<文件路径命中，文件名已隐去:{obj_short}>")

        if staged_modes.get(path_b) == "160000":
            unscannable.append(f"worktree:{safe_path_label(path, obj_short)}（子模块未扫描）")
            continue

        fp = pub / path
        if os.path.islink(fp):
            try:
                link_b = os.fsencode(os.readlink(fp))
            except OSError as exc:
                fail(f"无法读取工作区符号链接（对象 {obj_short}，{exc.__class__.__name__}），工具链**未推送**")
            if b"\x00" in link_b:
                unscannable.append(f"worktree:{safe_path_label(path, obj_short)}（符号链接含 NUL，无法扫描）")
                continue
            try:
                link_text = link_b.decode("utf-8")
            except UnicodeDecodeError:
                unscannable.append(f"worktree:{safe_path_label(path, obj_short)}（符号链接非 UTF-8，无法扫描）")
                continue
            scan_utf8_text(link_text, "worktree", path, obj_short, is_changelog=False)
            continue

        if not fp.exists():
            # 工作区已删除文件：真实推送前已因脏树中止；--scan-only 跳过读取不崩溃
            continue

        if fp.is_dir():
            unscannable.append(f"worktree:{safe_path_label(path, obj_short)}（目录/子模块未扫描）")
            continue

        try:
            raw = fp.read_bytes()
        except OSError as exc:
            fail(f"无法读取工作区文件（对象 {obj_short}，{exc.__class__.__name__}），工具链**未推送**")

        if b"\x00" in raw:
            if is_dirty:
                unscannable.append(f"worktree:{safe_path_label(path, obj_short)}（二进制文件未扫描）")
            else:
                historical_binaries.append(f"worktree:{safe_path_label(path, obj_short)}")
            continue

        try:
            content = raw.decode("utf-8")
        except UnicodeDecodeError:
            if is_dirty:
                unscannable.append(f"worktree:{safe_path_label(path, obj_short)}（非 UTF-8 编码，无法扫描）")
            else:
                historical_binaries.append(f"worktree:{safe_path_label(path, obj_short)}（历史非 UTF-8）")
            continue

        scan_utf8_text(
            content,
            "worktree",
            path,
            obj_short,
            is_changelog=(path == "CHANGELOG.md"),
        )

    if historical_binaries:
        info("历史未改二进制文件未扫描（放行）：" + "、".join(sorted(set(historical_binaries))))

    if unscannable:
        sys.stdout.write("\033[31m✗\033[0m 待扫描范围含无法扫描或未扫描对象，不能算作已通过，工具链**未推送**：\n")
        for item in sorted(set(unscannable)):
            sys.stdout.write(f"    {item}\n")
        if hits:
            sys.stdout.write("\033[31m✗\033[0m 同时存在泄漏命中（只列提交/位置与行号，不显示内容；不自动改写历史）：\n")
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

# ---------- 2. 实际推送（均固定推送已校验提交哈希，无强推） ----------
if [ "$SCAN_ONLY" -eq 0 ]; then
  push_private_notes "$ROOT" "笔记库（私有）"
  if [ "$NEED_PUB_PUSH" -eq 1 ]; then
    push_fixed "$PUB" "工具链（公开）" "$TARGET_SHA" "$UPSTREAM_REMOTE" "$UPSTREAM_BRANCH" "$AHEAD_T"
  fi
fi
exit $RC
