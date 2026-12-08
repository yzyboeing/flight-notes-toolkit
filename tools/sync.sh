#!/usr/bin/env bash
# sync.sh —— 笔记库一键同步：校验 → 本地提交（默认不推送）
#
# 在 vault（＝ git 仓库）里任意位置执行：
#     ./sync.sh "改了什么"          校验通过后本地提交
#     ./sync.sh --check             只跑校验，不提交
#     ./sync.sh --push "..."        校验、提交并推送（唯一会推送的方式；默认只本地提交）
#     ./sync.sh --no-push "..."     与默认相同，保留以兼容旧用法
#     ./sync.sh --no-build "..."    与默认相同（不再构建），保留以兼容旧用法
# 12-05（SD-297，用户「onenote 和 pdf 相关后续都不用了」）：Word / PDF 成品构建（原第 2～4 步）与 --full 停用，
# 工具移入 tools/archive/；App 由 study 库 build_web.sh 门禁出版。--full 报错退出。
#
# 任一校验失败即中止。SD-50：脚本默认绝不推送，只有显式 --push 才推。
# 工具链默认取本脚本所在目录，可用环境变量 TOOLKIT 覆盖。

set -uo pipefail

RED=$'\033[31m'; GRN=$'\033[32m'; YEL=$'\033[33m'; DIM=$'\033[2m'; RST=$'\033[0m'
die()  { printf '%s✗ %s%s\n' "$RED" "$*" "$RST" >&2; exit 1; }
ok()   { printf '%s✓%s %s\n' "$GRN" "$RST" "$*"; }
info() { printf '%s·%s %s\n' "$DIM" "$RST" "$*"; }
warn() { printf '%s!%s %s\n' "$YEL" "$RST" "$*"; }

# ---------- 参数 ----------
PUSH=0; EXPLICIT_PUSH=0; CHECK_ONLY=0; MSG=""
while [ $# -gt 0 ]; do
  case "$1" in
    --full)     die "--full（Word / PDF 全书重建）已停用（SD-297，12-05）：PDF 与 OneNote 不再出；App 用 study 库 tools/build_web.sh 门禁" ;;
    --check)    CHECK_ONLY=1 ;;
    --no-push)  PUSH=0; EXPLICIT_PUSH=0 ;;
    --push)     PUSH=1; EXPLICIT_PUSH=1 ;;
    --no-build) : ;;
    -m)         shift; MSG="${1:-}" ;;
    -h|--help)  sed -n '2,16p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*)         die "未知参数：$1" ;;
    *)          MSG="$1" ;;
  esac
  shift
done

# ---------- 定位 ----------
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(git rev-parse --show-toplevel 2>/dev/null)" || die "当前目录不在任何 git 仓库里"
cd "$ROOT" || die "无法进入 $ROOT"
[ -d notes_src ] || die "仓库根目录没有 notes_src/，这不是笔记库"

# 推送只由显式 --push 打开（SD-50 脚本级防呆；notes.noPush 配置不再需要，保留兼容）
[ "$EXPLICIT_PUSH" -eq 1 ] || PUSH=0

TOOLKIT="${TOOLKIT:-$SELF_DIR}"
[ -f "$TOOLKIT/check_src.py" ] || TOOLKIT="$ROOT/../pub/tools"
[ -f "$TOOLKIT/check_src.py" ] || die "找不到工具链（check_src.py），可设 TOOLKIT 环境变量指定"
TOOLKIT="$(cd "$TOOLKIT" && pwd)"
info "仓库 $ROOT"
info "工具链 $TOOLKIT"

# ---------- 1. 源码级校验 ----------
echo; info "[1/2] 源码级校验"
python3 "$TOOLKIT/check_src.py" --src notes_src || die "源码校验未通过，已中止（什么都没提交）"
python3 "$TOOLKIT/check_blocks.py" --src notes_src || die "块形态校验未通过，已中止（什么都没提交）"   # 12-05：去掉 [ -f ] 守卫，脚本缺失即失败
# 12-05 审计：配图检查器原先没有任何入口自动跑（K-L8 / K-L10 / 输出名核对），接进第 1 步。
# 输出名与受管块核对不到 1 秒、QRH 旁注图逐字核对约 12 秒，每次都跑；文字溢出要用 Chrome 排全部自绘图（约 80 秒），
# 只在未提交改动或未推送提交碰到 figures_src 或 notes_src/figures 时跑（推上去的图都经过这一步）。
# 12-05 第二批：原来只经 check_layout（PDF 总检查）或 --full 才跑的源级检查器改挂这里，硬失败（PDF 链停用后不能无处运行）
mkdir -p build
python3 "$TOOLKIT/check_figs.py" "$ROOT" | tail -1; [ "${PIPESTATUS[0]}" = 0 ] || die "自绘图数值核对（K-L7 check_figs.py）未通过，已中止"
python3 "$TOOLKIT/check_rules.py" "$ROOT" | tail -1; [ "${PIPESTATUS[0]}" = 0 ] || die "规则自检（K-RULES check_rules.py）未通过，已中止"
python3 "$TOOLKIT/check_linkage.py" --repo "$ROOT" --out build/联动检查报告.md | tail -1; [ "${PIPESTATUS[0]}" = 0 ] || die "联动检查有断链（build/联动检查报告.md），已中止"
# check_struct：存量错误逐条登记在 结构检查基线.json，只有新增才中止；读成品的 T27 / T30 用学习系统门禁同版 Word
GD="$(python3 -c "import json,sys;print(json.load(open(sys.argv[1]))['docx'])" "$ROOT/../study/build/gate_docx.json" 2>/dev/null || true)"
if [ -n "$GD" ] && [ -f "$GD" ]; then SD=(--docx "$GD"); else SD=(--docx /nonexistent); warn "没有学习系统门禁同版 Word（study/build/gate_docx.json），T27 / T30 本次未查"; fi
python3 "$TOOLKIT/check_struct.py" --repo "$ROOT" "${SD[@]}" --baseline "$ROOT/结构检查基线.json" > build/结构检查报告.md 2>&1 || { grep -E '^check_struct|^基线|新增' build/结构检查报告.md; die "结构检查有基线外新增错误（build/结构检查报告.md），已中止"; }
ok "$(head -1 build/结构检查报告.md | sed "s/；句末.*//")；$(grep '^基线' build/结构检查报告.md)"
if [ -d figures_src ]; then
  python3 figures_src/check_outkeys.py . >/dev/null || { python3 figures_src/check_outkeys.py . | tail -15; die "绘图脚本输出名核对未通过，已中止"; }
  # 12-08：撤图核对——相对 HEAD 撤掉的图，图上数字 / 英文须全部进正文（脚本缺失即失败）
  python3 figures_src/check_removed_figs.py . > build/撤图核对.log 2>&1 || { cat build/撤图核对.log | tail -20; die "撤图核对未通过（build/撤图核对.log），已中止"; }
  ok "$(tail -1 build/撤图核对.log)"
  python3 figures_src/qrh/build_figs.py notes_src --check | tail -3 ; [ "${PIPESTATUS[0]}" = 0 ] || die "QRH 受管块与叠加层不一致（build_figs.py --check），已中止"
  PJ="$HOME/flight-repos/校对/_work/pages.jsonl"   # check_qrh_figs 的手册逐页全文索引（校对/_work/idx.py、pdf_index.py 生成）
  [ -f "$PJ" ] || die "QRH 旁注图逐字核对缺原文提取 $PJ（在 ~/flight-repos/校对/_work 用 idx.py / pdf_index.py 重建），已中止"
  python3 figures_src/qrh/check_qrh_figs.py "$PJ" > build/QRH旁注图核对.log 2>&1 || { tail -15 build/QRH旁注图核对.log; die "QRH 旁注图逐字核对未通过（build/QRH旁注图核对.log），已中止"; }
  ok "QRH 旁注图逐字核对通过"
  # 12-06 SD-298 K-L11：插图未点开时图内最大字 ≤ 正文 15px（显示宽取 study 库 fig_widths.json，同构建入口）
  FC="$ROOT/../study/tests/test_fig_cap.py"
  if [ -f "$FC" ]; then
    STUDY_NOTES_REPO="$ROOT" python3 "$FC" > build/图内字号上限.log 2>&1 || { tail -15 build/图内字号上限.log; die "图内最大字大于正文 15px（K-L11，build/图内字号上限.log），已中止"; }
    ok "图内字号上限（K-L11）通过"
  else warn "没有 study 库，K-L11 图内字号上限本次未查"; fi
  if [ -n "$(git status --porcelain -- figures_src notes_src/figures)$(git diff --name-only '@{u}..HEAD' -- figures_src notes_src/figures 2>/dev/null)" ]; then
    python3 figures_src/check_overflow.py > build/配图溢出检查.log 2>&1 || { tail -15 build/配图溢出检查.log; die "配图文字溢出（build/配图溢出检查.log），已中止"; }
    ok "配图文字溢出检查通过"
  fi
fi

if [ "$CHECK_ONLY" = 1 ]; then echo; ok "仅校验模式，结束"; exit 0; fi

DIRTY=1
[ -z "$(git status --porcelain)" ] && DIRTY=0

# ---------- 2. 提交推送 ----------
echo; info "提交"
if [ "$DIRTY" = 0 ]; then
  warn "工作区无改动，跳过提交"
  # 没东西可提交，不代表没东西可推——之前的提交可能还堆在本地
  AHEAD="$(git rev-list --count @{u}..HEAD 2>/dev/null || echo 0)"
  if [ "$PUSH" = 1 ] && [ "${AHEAD:-0}" -gt 0 ]; then
    info "本地还有 $AHEAD 条未推送的提交，推送中"
    git push -q origin HEAD || die "推送失败（检查网络，或跑 gh auth status）"
    ok "已推送到 $(git remote get-url origin)"
  elif [ "${AHEAD:-0}" -gt 0 ]; then
    info "--no-push，$AHEAD 条提交仍未推送"
  fi
  exit 0
fi
if [ -z "$MSG" ]; then
  n="$(git status --porcelain -- notes_src | wc -l | tr -d ' ')"
  MSG="fix: 更新 $n 个笔记文件"
  warn "未给提交说明，自动用：$MSG"
fi
case "$MSG" in
  add:*|fix:*|refactor:*|docs:*|style:*|rule:*|chore:*) ;;
  *) MSG="fix: $MSG" ;;
esac

git add -A
git commit -q -m "$MSG" || die "提交失败"
ok "已提交 $(git log --oneline -1)"

if [ "$PUSH" = 1 ]; then
  git push -q origin HEAD || die "推送失败（检查网络，或跑 gh auth status）"
  ok "已推送到 $(git remote get-url origin)"
else
  info "--no-push，未推送"
fi
