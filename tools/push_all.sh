#!/usr/bin/env bash
# push_all.sh —— 一次把两个仓库都推上去
#
#     私有  flight-theory-notes    笔记正文，直接推
#     公开  flight-notes-toolkit   工具链，**先过泄漏扫描才推**
#
# 用法（在笔记库里任意位置，或显式给路径）：
#     push_all.sh [--scan-only] [笔记库路径]
#       --scan-only：只跑公开库包检查与泄漏扫描，不执行 git push
#
# 公开仓库的规则（规则总纲 硬约束第 9 条「笔记正文绝不进公开仓库」）：
#   · 推之前先跑包检查（tools/check_package.py，同 GitHub CI），不过就停下
#   · 再跑一次泄漏扫描：关键词表 + 本机绝对路径
#   · 关键词表**不存在时停下报告，不得当作通过**——它就是用来防这件事的
#   · git grep 报错（退出码非 0/1）一律停下报告，不得当作 0 命中
#   · 有命中就停下，不推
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

push_one() {   # $1=仓库路径  $2=名字
  local r="$1" n="$2" ahead
  ahead="$(git -C "$r" rev-list --count @{u}..HEAD 2>/dev/null || echo 0)"
  if [ "$ahead" -eq 0 ]; then info "$n 无待推送提交"; return 0; fi
  if git -C "$r" push -q origin HEAD; then
    ok "$n 已推送 $ahead 条 → $(git -C "$r" remote get-url origin)"
  else
    no "$n 推送失败（检查网络，或跑 gh auth status）"; RC=1
  fi
}

# ---------- 1. 私有：笔记库 ----------
if [ "$SCAN_ONLY" -eq 0 ]; then
  push_one "$ROOT" "笔记库（私有）"
fi

# ---------- 2. 公开：工具链，先扫描 ----------
AHEAD_T=1
if [ "$SCAN_ONLY" -eq 0 ]; then
  AHEAD_T="$(git -C "$PUB" rev-list --count @{u}..HEAD 2>/dev/null || echo 0)"
fi
if [ "$AHEAD_T" -eq 0 ]; then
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
    [ -s "$c" ] && { KW="$c"; break; }
  done
  if [ -z "$KW" ]; then
    no "找不到泄漏扫描关键词表（~/.leakscan-keywords 或 $ROOT/.leakscan-keywords）"
    warn "按规则：表不存在时停下报告，不得当作通过。工具链**未推送**。"
    exit 1
  fi
  info "泄漏扫描（只扫工作区，关键词表 ${KW}，$(wc -l < "$KW" | tr -d ' ') 条）"
  # 11-16：只扫 git 管理的文件（已跟踪 + 未跟踪但没被忽略，含未提交改动）；被 .gitignore 忽略的 node_modules 等本机依赖永远推不上去，
  # 不扫（mini 上装了 @types/node，路径示例误报）。git grep 读工作区内容，比原来只多排除了被忽略的文件。
  # 12-29：区分 git grep 退出码——0=命中、1=无命中、>=2=扫描出错，绝不用 || true 吞错放行。
  HITS=""
  RAW_HITS=""
  if RAW_HITS="$(cd "$PUB" && git grep --untracked -nIf "$KW" 2>&1)"; then
    HITS="$(printf '%s\n' "$RAW_HITS" | grep -v '^CHANGELOG\.md:' || true)"
  else
    GRC=$?
    if [ "$GRC" -ne 1 ]; then
      no "泄漏扫描执行失败（关键词表 git grep 退出码 ${GRC}），工具链**未推送**"
      exit 1
    fi
  fi
  # 模式拼出来而不是写死，否则本脚本自己会被自己扫中
  UPAT="/$(printf 'Users')/|/$(printf 'home')/[a-z]|/$(printf 'sessions')/"
  PATHS=""
  if PATHS="$(cd "$PUB" && git grep --untracked -nIE "$UPAT" 2>&1)"; then
    :
  else
    PRC=$?
    if [ "$PRC" -ne 1 ]; then
      no "泄漏扫描执行失败（路径 git grep 退出码 ${PRC}），工具链**未推送**"
      exit 1
    fi
    PATHS=""
  fi
  if [ -n "$HITS" ] || [ -n "$PATHS" ]; then
    no "扫描有命中，工具链**未推送**（只列文件:行，不显示内容）"
    { [ -n "$HITS" ] && printf '%s\n' "$HITS"; [ -n "$PATHS" ] && printf '%s\n' "$PATHS"; } \
      | cut -d: -f1-2 | sort -u | sed 's/^/    /'
    exit 1
  fi
  ok "泄漏扫描无命中"
  if [ "$SCAN_ONLY" -eq 0 ]; then
    push_one "$PUB" "工具链（公开）"
  fi
fi
exit $RC
