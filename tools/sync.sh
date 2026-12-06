#!/usr/bin/env bash
# sync.sh —— 笔记库一键同步：校验 → 重建 docx → 本地提交（默认不推送）
#
# 在 vault（＝ git 仓库）里任意位置执行：
#     ./sync.sh "改了什么"          只重建有改动的模块
#     ./sync.sh --full "改了什么"   重建全书（页数随字体环境变化，PingFang SC 下约 370 页）
#     ./sync.sh --check             只跑校验，不构建不提交
#     ./sync.sh --push "..."        构建、提交并推送（唯一会推送的方式；默认只本地提交）
#     ./sync.sh --no-push "..."     与默认相同，保留以兼容旧用法
#     ./sync.sh --no-build "..."    只提交推送，不重建 docx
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
FULL=0; PUSH=0; EXPLICIT_PUSH=0; CHECK_ONLY=0; BUILD=1; MSG=""
BUILT=""                        # 换行分隔的成品清单（bash 3.2 下比数组稳）
while [ $# -gt 0 ]; do
  case "$1" in
    --full)     FULL=1 ;;
    --check)    CHECK_ONLY=1 ;;
    --no-push)  PUSH=0; EXPLICIT_PUSH=0 ;;
    --push)     PUSH=1; EXPLICIT_PUSH=1 ;;
    --no-build) BUILD=0 ;;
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
# 2026-10-17：构建锁——两个会话同时跑构建会互相冲掉 build/ 里的临时文件（10-16 分叉会话撞车）。--check 只校验不构建，不加锁
if [ "$CHECK_ONLY" != 1 ]; then
  LOCK="$ROOT/build/.build.lock"; mkdir -p "$ROOT/build"
  if ! mkdir "$LOCK" 2>/dev/null; then
    OLD="$(cat "$LOCK/pid" 2>/dev/null || true)"
    if [ -n "$OLD" ] && kill -0 "$OLD" 2>/dev/null; then
      die "另一个构建正在进行（进程 $OLD，$(cat "$LOCK/info" 2>/dev/null)），请等它结束再跑"
    fi
    rm -rf "$LOCK"; mkdir "$LOCK" || die "构建锁创建失败：$LOCK"   # 上次异常退出留下的锁
  fi
  echo $$ > "$LOCK/pid"; printf '%s %s\n' "$(date '+%m-%d %H:%M')" "sync.sh ${MSG:-}" > "$LOCK/info"
  trap 'rm -rf "$LOCK"' EXIT
fi
cd "$ROOT" || die "无法进入 $ROOT"
[ -d notes_src ] || die "仓库根目录没有 notes_src/，这不是笔记库"

# 推送只由显式 --push 打开（SD-50 脚本级防呆；notes.noPush 配置不再需要，保留兼容）
[ "$EXPLICIT_PUSH" -eq 1 ] || PUSH=0

TOOLKIT="${TOOLKIT:-$SELF_DIR}"
[ -f "$TOOLKIT/assemble.py" ] || TOOLKIT="$ROOT/../pub/tools"
[ -f "$TOOLKIT/assemble.py" ] || die "找不到工具链（assemble.py），可设 TOOLKIT 环境变量指定"
TOOLKIT="$(cd "$TOOLKIT" && pwd)"
# 成品设置（2026-10-14）：先读库内 成品设置.gitconfig（随克隆 / bundle 走），没有的键再读本机 git config
cfg(){ git config -f "$ROOT/成品设置.gitconfig" --get "$1" 2>/dev/null || git config --get "$1"; }
info "仓库 $ROOT"
info "工具链 $TOOLKIT"

mod_name() {
  case "$1" in
    0) echo "基础知识速查区" ;;   1) echo "第一章_系统描述" ;;
    2) echo "第二章_操作程序" ;; 3) echo "第三章_运行规范" ;;
    4) echo "第四章_特殊情况与风险" ;;  5) echo "第五章_故障处置" ;;
    6) echo "附录_机型差异" ;;
    *) echo "mod$1" ;;
  esac
}

# ---------- 1. 源码级校验 ----------
echo; info "[1/5] 源码级校验"
python3 "$TOOLKIT/check_src.py" --src notes_src || die "源码校验未通过，已中止（什么都没提交）"
if [ -f "$TOOLKIT/check_blocks.py" ]; then
  python3 "$TOOLKIT/check_blocks.py" --src notes_src || die "块形态校验未通过，已中止（什么都没提交）"
fi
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
  python3 figures_src/qrh/build_figs.py notes_src --check | tail -3 ; [ "${PIPESTATUS[0]}" = 0 ] || die "QRH 受管块与叠加层不一致（build_figs.py --check），已中止"
  PJ="$HOME/flight-repos/校对/_work/pages.jsonl"   # check_qrh_figs 的手册逐页全文索引（校对/_work/idx.py、pdf_index.py 生成）
  [ -f "$PJ" ] || die "QRH 旁注图逐字核对缺原文提取 $PJ（在 ~/flight-repos/校对/_work 用 idx.py / pdf_index.py 重建），已中止"
  python3 figures_src/qrh/check_qrh_figs.py "$PJ" > build/QRH旁注图核对.log 2>&1 || { tail -15 build/QRH旁注图核对.log; die "QRH 旁注图逐字核对未通过（build/QRH旁注图核对.log），已中止"; }
  ok "QRH 旁注图逐字核对通过"
  if [ -n "$(git status --porcelain -- figures_src notes_src/figures)$(git diff --name-only '@{u}..HEAD' -- figures_src notes_src/figures 2>/dev/null)" ]; then
    python3 figures_src/check_overflow.py > build/配图溢出检查.log 2>&1 || { tail -15 build/配图溢出检查.log; die "配图文字溢出（build/配图溢出检查.log），已中止"; }
    ok "配图文字溢出检查通过"
  fi
fi

if [ "$CHECK_ONLY" = 1 ]; then echo; ok "仅校验模式，结束"; exit 0; fi

DIRTY=1
[ -z "$(git status --porcelain)" ] && DIRTY=0
if [ "$DIRTY" = 0 ] && [ "$FULL" = 0 ]; then
  echo; warn "工作区没有任何改动"
  if [ "$PUSH" = 1 ]; then
    info "仍尝试推送本地已有提交"
    git push -q origin HEAD && ok "推送完成" || warn "无可推送内容"
  fi
  exit 0
fi
[ "$DIRTY" = 0 ] && info "工作区无改动，但 --full 要求重建"

# ---------- 1b. 速查区改动的连带检查（SD-92，2026-09-30 用户：速查区改了，后续章节对应内容要一并改） ----------
# SD-139（2026-10-05 用户）：第零章速查区已删除，速查连带检查停用
# SD-146（2026-10-06）：速查版独立成册、以正文为准——反过来提示「正文改了哪些块，绑定它们的速查条目要同步」
# SD-242（2026-10-29）：唯一真源 notes_src，速查源只读溯源——只在 BUILD_QR=1 出溯源对照时提示
if [ -n "${BUILD_QR:-}" ] && [ -f "$TOOLKIT/quickref_sync_hint.py" ]; then python3 "$TOOLKIT/quickref_sync_hint.py" || true; fi

# ---------- 2. 找出改了哪些模块 ----------
# core.quotepath=false：否则中文路径会被转义成 \346\250\241，匹配不到模块号
CHANGED="$(
  { git -c core.quotepath=false diff --name-only HEAD -- notes_src 2>/dev/null
    git -c core.quotepath=false ls-files --others --exclude-standard -- notes_src 2>/dev/null
  } | sed -n 's#^notes_src/\([0-9]\)[^/]*/.*#\1#p' | sort -u | tr '\n' ' '
)"
CHANGED="$(echo "$CHANGED" | sed 's/ *$//')"

# 2026-10-22 变化页对比：构建前留存上一版成品（page_diff.py 对比用）
mkdir -p build/_上一版 && for _s in B737机型理论速查笔记 B737机型理论速查; do [ -f "build/$_s.pdf" ] && cp -p "build/$_s.pdf" "build/_上一版/$_s.pdf"; done
echo
if [ "$FULL" = 1 ]; then
  info "[2/5] 全书重建模式"
elif [ -z "$CHANGED" ]; then
  info "[2/5] 改动不涉及 notes_src 正文，跳过构建"
  BUILD=0
else
  info "[2/5] 改动模块：$CHANGED"
fi

# ---------- 3-4. 组装 + 渲染 + 排版校验 ----------
if [ "$BUILD" = 1 ]; then
  echo; info "[3/5] 组装"
  python3 "$TOOLKIT/assemble.py" --src notes_src --out build || die "组装失败"

  NODE_PATH="$ROOT/node_modules"; export NODE_PATH
  [ -d "$NODE_PATH/docx" ] || die "缺 docx 模块，先在仓库根目录跑：npm install docx"
  # 封面署名与 git 提交身份是两回事：git 身份可能用账号名/化名，
  # 而成品封面要署真名。优先取仓库本地配置 notes.docAuthor：
  #     git config notes.docAuthor "by　张三"
  # 没设才退回 user.name。
  DOC_AUTHOR="${DOC_AUTHOR:-$(cfg notes.docAuthor || git config user.name)}"
  export DOC_AUTHOR
  # 封面版次与声明（可选）：git config notes.docEdition "20260930"；git config notes.docNotice "…"
  # SD-142（2026-10-05 用户）：封面版本号与文件名同为版本名「月日 + R + 当天第几版」（如 1005R7）——
  # notes_src 相对最新 baseline/* 标签有改动（含未提交）时，印下一版的版本名（出基线时按它打标签）；没有改动时印最新基线的版本名
  if [ "$FULL" = 1 ] && [ -z "${DOC_EDITION:-}" ]; then
    LASTBL="$(git tag --list 'baseline/*' --sort=-creatordate | head -1)"
    if [ -z "$LASTBL" ] || ! git diff --quiet "$LASTBL" -- notes_src 速查 2>/dev/null; then
      VER="$(python3 "$TOOLKIT/release_name.py" --next | awk '{print $1}')"
    else
      VER="$(python3 "$TOOLKIT/release_name.py" "$LASTBL")"
    fi
    if [ -n "$VER" ] && [ "$(cfg notes.docEdition)" != "$VER" ]; then
      git config notes.docEdition "$VER"; ok "版本号更新为 $VER（SD-142）"
    fi
  fi
  # 2026-10-15：版本号同时写进库内 成品设置.gitconfig（check_layout 等先读它），避免封面与检查器各读一处
  if [ -n "${DOC_EDITION:-}" ] && [ "$FULL" = 1 ]; then git config notes.docEdition "$DOC_EDITION"; fi
  DOC_EDITION="${DOC_EDITION:-$(git config --get notes.docEdition)}"; export DOC_EDITION
  if [ -f "$ROOT/成品设置.gitconfig" ] && [ "$(git config -f "$ROOT/成品设置.gitconfig" --get notes.docEdition)" != "$DOC_EDITION" ]; then
    git config -f "$ROOT/成品设置.gitconfig" notes.docEdition "$DOC_EDITION"
  fi
  DOC_FIGS="${DOC_FIGS:-}"; export DOC_FIGS   # SD-185（2026-10-15 用户）：完整版放回第一章系统原理图；速查版用 DOC_QR_FIGS（quickref.py），仍只排目视参考图（SD-136 补充）
  # SD-118 速查「按主题查」索引（主题表按条目标题引用）
  DOC_QRTOPICS="${DOC_QRTOPICS:-$ROOT/速查主题索引.json}"; export DOC_QRTOPICS
  # SD-233（2026-10-23 两本整合第四步）：完整版「速查目录」——速查的 8 段主题、条目指向完整版（qr_directory.py 生成，排在总目录之后）；
  #   取代 SD-139 / 149 的五维「按主题查」（按主题查索引.json 已撤）。DOC_TOPICS_KEY=1 时目录里加灰色「要点」行
  python3 "$TOOLKIT/qr_directory.py" --repo "$ROOT" --out "$ROOT/build/速查目录.json" || die "速查目录生成失败（qr_directory.py）"
  DOC_TOPICS="$ROOT/build/速查目录.json"; DOC_TOPICS_FRONT=1; DOC_TOPICS_TITLE="速查目录"; export DOC_TOPICS DOC_TOPICS_FRONT DOC_TOPICS_TITLE
  # SD-209 L3 附录「缩写与术语」1019R6 撤销（记录第 19 / 48 条，用户：去掉专门的缩写查询页）——缩写写在表下注；不再导出 DOC_ABBR
  unset DOC_ABBR
  # 2026-10-12 用户取消正文「相关」行（「太乱了」）：不再传 DOC_RELATED（相关节索引.json 停用备查）
  unset DOC_RELATED
  DOC_NOTICE="${DOC_NOTICE:-$(cfg notes.docNotice)}"; export DOC_NOTICE
  DOC_PREFACE="${DOC_PREFACE:-$ROOT/前言.md}"; export DOC_PREFACE   # SD-51 前言页（文件不存在则不出前言）
  DOC_PREFACE_SIGNATURE="${DOC_PREFACE_SIGNATURE:-$(cfg notes.docPrefaceSignature)}"; export DOC_PREFACE_SIGNATURE
  DOC_USAGE="${DOC_USAGE:-$ROOT/使用说明.md}"; export DOC_USAGE   # 1019R6（记录第 49 条）：前言后的「使用说明」页
  DOC_EDITION_SUFFIX="${DOC_EDITION_SUFFIX:-$(cfg notes.docEditionSuffix)}"; export DOC_EDITION_SUFFIX   # 封面「版本号 ××××R×　·　YZYBOEING」
  # SD-67（2026-09-29 用户）：主题线索引页撤出成品。源文件 主题线索引.md 保留在库里，
  # 需要时把下一行取消注释即可恢复。
  # DOC_TOPICINDEX="${DOC_TOPICINDEX:-$ROOT/主题线索引.md}"; export DOC_TOPICINDEX
  # 印刷方式（可选）：git config notes.docBW 1（黑白：限制值改黑色加粗 + 下划线）；git config notes.docDuplex 1（双面：镜像页边距、奇偶页页眉页脚、每章从右页开始）
  DOC_BW="${DOC_BW:-$(cfg notes.docBW)}"; export DOC_BW
  TBL_DUMP="${TBL_DUMP:-1}"; export TBL_DUMP   # 2026-10-16：表格排版导出 build/tbl_dump_*.jsonl，check_pair.py 比对两本同表
  DOC_DUPLEX="${DOC_DUPLEX:-$(cfg notes.docDuplex)}"; export DOC_DUPLEX

  echo; info "[4/5] 渲染 docx"
  if [ "$FULL" = 1 ]; then
    # 2026-09-30 用户：成品文件名「B737机型理论知识笔记」
    out="build/B737机型理论速查笔记.docx"
    DOC_HEADER="${DOC_HEADER:-B737-NG / B737-8 机型理论速查笔记}"; export DOC_HEADER
    python3 "$TOOLKIT/make_book.py" || die "拼合订本失败"
    # E6（2026-10-21 规则重组方案）：速查版与完整版并行构建——速查用独立的 LibreOffice profile，在后台跑，总检查前等它结束
    QRPID=""
    # SD-234（2026-10-24 用户：「之前的两个版本都只做溯源，以后只维护这个最新版这一本」）：速查单册默认不再构建；要出溯源对照时 BUILD_QR=1
    if [ -n "${BUILD_QR:-}" ] && [ -f "$TOOLKIT/quickref.py" ] && [ -z "${SYNC_SERIAL:-}" ]; then
      ( LO_PROFILE="${TMPDIR:-/tmp}/lo-sync-profile-qr" python3 "$TOOLKIT/quickref.py" --repo "$ROOT" > build/quickref_run.log 2>&1; echo "QREXIT $?" >> build/quickref_run.log ) &
      QRPID=$!
      trap 'if [ -n "${QRPID:-}" ]; then pkill -P "$QRPID" 2>/dev/null; kill "$QRPID" 2>/dev/null; fi; [ -n "${LOCK:-}" ] && rm -rf "$LOCK"' EXIT   # 完整版失败中止时不留后台进程
      info "速查版在后台并行构建（日志 build/quickref_run.log）"
    fi
    # SD-79（2026-09-30 用户）：一页放得下的表绝不拆开——fit_fix.py 两遍排版（出 PDF 实测断表 → 强制整表同页 → 重出）
    python3 "$TOOLKIT/fit_fix.py" build/book.md "$out" || die "全书渲染失败（横版）"
    # SD-71（2026-09-29 用户）：只出横版。竖版的表格在窄版面里文字堆叠严重、不利阅读，不再产出、也不再为竖版优化排版。
    # 需要临时出竖版时手动运行：DOC_PORTRAIT=1 node "$TOOLKIT/build_docx.js" build/book.md build/737 机型理论速查笔记_竖版.docx
    # SD-139（2026-10-05 用户）：「以后的速查笔记也就不用再维护了，以后只维护这一本笔记」——速查单册停出（原生成步骤见 git 历史）
    BUILT="$out"
  else
    for n in $CHANGED; do
      if [ ! -f "build/mod$n.md" ]; then warn "build/mod$n.md 不存在，跳过"; continue; fi
      out="build/$(mod_name "$n").docx"
      node "$TOOLKIT/build_docx.js" "build/mod$n.md" "$out" || die "模块 $n 渲染失败"
      BUILT="$BUILT${BUILT:+$'\n'}$out"
    done
  fi

  SOF="$(command -v soffice 2>/dev/null || true)"
  [ -n "$SOF" ] || SOF="/Applications/LibreOffice.app/Contents/MacOS/soffice"
  if [ -x "$SOF" ]; then
    echo "$BUILT" | while IFS= read -r f; do
      [ -n "$f" ] || continue
      pdf="build/$(basename "${f%.docx}").pdf"
      # 转换一律输出到干净的临时目录再拷回来。两个原因：
      #   · 直接往已存在的 PDF 上覆写，在某些文件系统（网络盘 / 受限挂载）会以
      #     Io/Abort 失败；先写临时目录再 cp 覆盖最稳。
      #   · 临时目录里有没有产物，是「这次到底转成功没有」的唯一可信判据，
      #     不会被上一轮留下的旧 PDF 冒充。
      # -env:UserInstallation 给 headless 一个独立 profile：LibreOffice 图形界面
      # 开着时默认 profile 被占用，转换会失败且不报错；独立 profile 可以并存。
      LOPROF="${TMPDIR:-/tmp}/lo-sync-profile"
      LOTMP="$(mktemp -d)"; LOLOG="$(mktemp)"
      # SD-107：LibreOffice 不读 ~/Library/Fonts，把思源字体复制进独立 profile 的 user/fonts
      mkdir -p "$LOPROF/user/fonts"
      for ff in "$HOME"/Library/Fonts/SourceHan*.otf; do [ -f "$ff" ] && { cmp -s "$ff" "$LOPROF/user/fonts/$(basename "$ff")" || cp "$ff" "$LOPROF/user/fonts/"; }; done
      fresh="$LOTMP/$(basename "${f%.docx}").pdf"
      # 2026-10-07：fit_fix 最后一遍已转好同一份 docx 的 PDF（标记里记着 docx 的修改时间）→ 直接用，省一次整本转换
      # 2026-10-14：修改时间改用 python 取（原 `stat -f %m` 是 macOS 写法，Linux 上含义不同；噜噜在 Linux 虚拟机上重建）
      if [ -f "$f.pdf-ok" ] && [ -f "$pdf" ] && [ "$(cat "$f.pdf-ok")" = "$(python3 -c 'import os,sys;print(int(os.path.getmtime(sys.argv[1])))' "$f")" ]; then
        cp "$pdf" "$fresh"; info "沿用 fit_fix 最后一遍的 PDF（不重转）"
      else
        "$SOF" -env:UserInstallation="file://$LOPROF" \
               --headless --convert-to pdf --outdir "$LOTMP" "$f" >"$LOLOG" 2>&1
      fi
      if [ ! -f "$fresh" ]; then
        printf '%s✗ %s%s\n' "$RED" "LibreOffice 没能生成 $(basename "$pdf") —— 排版校验未做，不算通过" "$RST" >&2
        printf '%s  LibreOffice 输出：%s\n' "$DIM" "$RST" >&2
        tail -12 "$LOLOG" | sed 's/^/    /' >&2
        printf '%s  排查：确认已装（brew install --cask libreoffice）；仍失败可删掉 %s 重试%s\n' \
               "$DIM" "$LOPROF" "$RST" >&2
        rm -rf "$LOTMP" "$LOLOG"; exit 1
      fi
      cp "$fresh" "$pdf" || { printf '%s✗ 写不进 %s%s\n' "$RED" "$pdf" "$RST" >&2; rm -rf "$LOTMP" "$LOLOG"; exit 1; }
      # 打开 PDF 时直接展开书签栏（PageMode=UseOutlines）；没有 PyMuPDF 时跳过
      python3 - "$pdf" <<'PYEOF' 2>/dev/null || true
import sys, os
try:
    import pymupdf
except ImportError:
    import fitz as pymupdf
import re
p = sys.argv[1]; d = pymupdf.open(p); d.set_pagemode('UseOutlines')
# 2026-10-01 用户：「去掉所有目录中的单位符号例如 m/kt」——书签里去掉标题末尾的「（单位：…）」括注（可嵌套一层括号），正文标题保留
toc = d.get_toc(simple=False); ch = 0
for e in toc:
    t = re.sub(r'\s*（单位：(?:[^（）]|（[^（）]*）)*）', '', e[1])
    t = re.sub(r'\s*【737[^】]*】', '', t)   # SD-195（F11）：书签不写机型标签，正文标题保留（2026-10-16）
    if t != e[1]: e[1] = t; ch += 1
if ch: d.set_toc(toc)
d.save(p + '.tmp', garbage=3, deflate=True); d.close(); os.replace(p + '.tmp', p)
PYEOF
      # SD-236（2026-10-24 用户）：页脚页码跳回本页知识点所在的速查目录页（Word 页脚一章一个做不到，PDF 生成后逐页改链接，不重排）
      python3 "$TOOLKIT/footer_toc_links.py" "$pdf" | sed 's/^/  /' || warn "页脚页码落点没改成（不影响排版）"
      rm -rf "$LOTMP" "$LOLOG"
      python3 "$TOOLKIT/verify.py" "$pdf" || exit 1
    done || die "排版校验未通过，已中止（未提交）"
    ok "排版校验通过"
    # 速查版（SD-146）：速查/速查源.md 生成单册；放在总检查之前，让 check_layout 查到的是本次生成的速查版（2026-10-06）
    if [ "$FULL" = 1 ] && [ -n "${QRPID:-}" ]; then
      wait "$QRPID"
      grep -q '^QREXIT 0$' build/quickref_run.log && grep -v '^QREXIT' build/quickref_run.log | tail -1 | sed 's/^/  /' || { warn "速查版生成失败（不影响完整版）"; tail -5 build/quickref_run.log | sed 's/^/    /'; }
    elif [ "$FULL" = 1 ] && [ -n "${BUILD_QR:-}" ] && [ -f "$TOOLKIT/quickref.py" ]; then
      python3 "$TOOLKIT/quickref.py" --repo "$ROOT" 2>/dev/null | tail -1 | sed 's/^/  /' || warn "速查版生成失败（不影响完整版）"
    fi
    # 2026-10-21：速查版也跑 verify.py（空白页 / 标签泄漏等）；原先只查完整版，速查 1021R1 第 15 页空白页漏报
    QRPDF="build/B737机型理论速查.pdf"
    if [ "$FULL" = 1 ] && [ -n "${BUILD_QR:-}" ] && [ -f "$QRPDF" ]; then
      if QV="$(python3 "$TOOLKIT/verify.py" "$QRPDF" 2>&1)"; then ok "速查版校验通过"; else warn "速查版校验未通过（收工前须改到 0）："; printf '%s\n' "$QV" | sed 's/^/    /'; fi
    fi
    # 2026-10-16（待改清单第 6 / 16 条）：两本同表对比——同格排法不同、表头 / 列数不同报错误；收工前改到 0
    if [ "$FULL" = 1 ] && [ -n "${BUILD_QR:-}" ] && [ -f "$TOOLKIT/check_pair.py" ]; then
      if python3 "$TOOLKIT/check_pair.py" --repo "$ROOT" | sed 's/^/  /'; then :; else warn "两本同表有错误 → build/两本同表对照报告.md（收工前须改到 0）"; fi
    fi
    # SD-79 总检查器：规则见 pub/prompt/layout-checklist.md。报告写 build/排版检查报告.md；
    # 有「错误」只警告不中止（成品仍要交给用户看），但收工前必须改到 0。
    if [ "$FULL" = 1 ] && [ -f "$TOOLKIT/check_layout.py" ]; then
      echo; info "[4b] 排版与规则总检查（check_layout.py）"
      if python3 "$TOOLKIT/check_layout.py" --repo "$ROOT" --no-src --out build/排版检查报告.md >/dev/null 2>&1; then
        ok "总检查：$(sed -n '3p' build/排版检查报告.md)"
      else
        warn "总检查：$(sed -n '3p' build/排版检查报告.md) —— 错误必须改到 0，详见 build/排版检查报告.md"
        grep -q "^- \[T13\]" build/排版检查报告.md && info "有列宽空白收不掉（T13）：python3 $TOOLKIT/autow.py --from-report 按实测定宽，再用 preview.py 单节复查"
      fi
      # 2026-10-23（SD-232）：速查摘录报告原来只有 qr_build.sh 写，全量后留着旧的——1023R8 自审误把 10-22 的旧 T13 当成本轮错误；全量也按主报告重写一份
      [ -n "${BUILD_QR:-}" ] && python3 - <<'PY'
t = open('build/排版检查报告.md', encoding='utf-8').read()
keep = [l for l in t.splitlines() if not l.startswith('- [') or '单册' in l or '速查' in l]
open('build/排版检查报告_速查.md', 'w', encoding='utf-8').write('\n'.join(keep) + '\n')
PY
    fi
    # 2026-10-22 变化页对比（用户：每轮只看变化过的页）：与上一版逐页对齐，旧 / 新并排拼图 → build/变化页对比/
    for _s in B737机型理论速查 B737机型理论速查笔记; do
      if [ -f "build/_上一版/$_s.pdf" ] && [ -f "build/$_s.pdf" ] && [ "build/$_s.pdf" -nt "build/_上一版/$_s.pdf" ]; then
        _t=$([ "$_s" = B737机型理论速查 ] && echo 速查 || echo 详解)
        python3 "$TOOLKIT/page_diff.py" "build/_上一版/$_s.pdf" "build/$_s.pdf" build/变化页对比 --tag "$_t" 2>/dev/null | sed "s/^/  /"
      fi
    done
    # SD-114 联动检查：改动有没有按逻辑同步到全笔记（引用完整性是错误；旧写法残留 / 同值异色 / 联动面是提醒）
    if [ "$FULL" = 1 ] && [ -f "$TOOLKIT/check_struct.py" ]; then   # SD-203：源文件级结构检查（定宽空白、首列换行、表里混行、表内注行、句末标点 A）
      echo; info "[4d] 结构检查（check_struct.py）"
      CS="$(python3 "$TOOLKIT/check_struct.py" --repo "$ROOT" 2>&1)"; printf '# 结构检查报告\n\n%s\n' "$CS" > build/结构检查报告.md
      if printf '%s' "$CS" | grep -q 'T24'; then warn "$(printf '%s' "$CS" | head -1)（有句末标点错误，跑 punct_rule.py --apply）"; else ok "$(printf '%s' "$CS" | head -1) → build/结构检查报告.md"; fi
    fi
    if [ "$FULL" = 1 ] && [ -f "$TOOLKIT/check_linkage.py" ]; then
      echo; info "[4c] 联动检查（check_linkage.py，对比上一个 baseline/* 标签）"
      if LK="$(python3 "$TOOLKIT/check_linkage.py" --repo "$ROOT" --out build/联动检查报告.md 2>&1)"; then
        ok "$LK"
      else
        warn "$LK —— 断链必须改到 0，详见 build/联动检查报告.md"
      fi
    fi
    # SD-111：每次全量重建同时更新《笔记结构索引》（给噜噜判断知识点放哪里），随新基线一起交给噜噜
    if [ "$FULL" = 1 ] && [ -f "$TOOLKIT/notes_index.py" ]; then
      python3 "$TOOLKIT/notes_index.py" notes_src "build/B737机型理论速查笔记.pdf" build/笔记结构索引.md "$(git -C "$ROOT" rev-parse --short HEAD 2>/dev/null)" >/dev/null 2>&1 \
        && ok "笔记结构索引已更新：build/笔记结构索引.md" || warn "笔记结构索引生成失败（不影响成品）"
    fi
    # 私有库自带全部规则与交接资料（2026-10-02 用户：库交给任何新 AI 都能接手）：每次全量重建同步一次副本
    if [ "$FULL" = 1 ]; then
      mkdir -p "$ROOT/规则" "$ROOT/交接" "$ROOT/协作/噜噜"
      cp "$TOOLKIT/../prompt/portable-instruction.md" "$ROOT/规则/规则总纲.md" 2>/dev/null
      cp "$TOOLKIT/../prompt/layout-checklist.md"     "$ROOT/规则/排版规则总表.md" 2>/dev/null
      cp "$TOOLKIT/../prompt/content-core.md"         "$ROOT/规则/内容校对核心规则.md" 2>/dev/null
      cp "$TOOLKIT/../prompt/lessons.md"              "$ROOT/规则/经验与教训.md" 2>/dev/null   # 2026-10-23 规则统一整理（方案 A）
      cp "$TOOLKIT/../prompt/SKILL.md"                "$ROOT/规则/B737笔记总规范_单文件.md" 2>/dev/null   # 单文件版（export_prompt.py 生成），给网页端 AI 直接粘贴
      # 给噜噜的规则与台账（2026-10-05 单源）：正本在 pub/prompt（排版规则总表、内容校对核心规则）与私有库根目录（内容裁定台账.json），
      # 先拷进桌面交接包；下面的噜噜镜像再从交接包整体拷回（含 *.json），不要再直接写 协作/噜噜/（那里每次会被清空重建）
      HB="$HOME/Desktop/飞行理论笔记整理/Muse交接包"
      if [ -d "$HB" ]; then
        cp "$TOOLKIT/../prompt/layout-checklist.md" "$HB/排版规则总表.md" 2>/dev/null
        cp "$TOOLKIT/../prompt/content-core.md"     "$HB/内容校对核心规则.md" 2>/dev/null
        cp "$TOOLKIT/../prompt/portable-instruction.md" "$HB/规则总纲.md" 2>/dev/null   # SD-169：噜噜也读总纲
        cp "$TOOLKIT/../prompt/lessons.md" "$HB/经验与教训.md" 2>/dev/null
        cp "$TOOLKIT/../prompt/SKILL.md" "$HB/SKILL.md" 2>/dev/null   # 2026-10-23：交接包里叫 SKILL.md（噜噜第十一版通知按此名读；原名与 SKILL.md 并存成两份）
        [ -f "$ROOT/内容裁定台账.json" ] && cp "$ROOT/内容裁定台账.json" "$HB/" 2>/dev/null
      fi
      cp "$TOOLKIT/../prompt/standing-decisions.md"   "$ROOT/规则/长期决策.md" 2>/dev/null
      [ -f build/笔记结构索引.md ] && cp build/笔记结构索引.md "$ROOT/笔记结构索引.md"
      HAND="$HOME/Desktop/飞行理论笔记整理"
      if [ -d "$HAND" ]; then
        cp "$HAND/00_先读我_AI交接.md" "$ROOT/交接/" 2>/dev/null
        [ -f "$HAND/现状一页纸.md" ] && cp "$HAND/现状一页纸.md" "$ROOT/交接/" 2>/dev/null
        cp "$HAND"/AI交接/0*.md "$ROOT/交接/" 2>/dev/null
        rm -rf "$ROOT/协作/噜噜"; mkdir -p "$ROOT/协作/噜噜"
        cp "$HAND"/Muse交接包/*.md "$HAND"/Muse交接包/*.json "$HAND"/噜噜_*.md "$ROOT/协作/噜噜/" 2>/dev/null
        [ -f "$HAND/噜噜收件箱/README.md" ] && cp "$HAND/噜噜收件箱/README.md" "$ROOT/协作/噜噜/噜噜收件箱_README.md"
      fi
      ok "规则 / 结构索引 / 交接快照 / 噜噜指令 已同步进私有库"
      # K-RULES（2026-10-21）：副本复制完再核一次与真本一致（过时说法、K- 号已在排版总检查里查过）
      if [ -f "$TOOLKIT/check_rules.py" ]; then
        python3 "$TOOLKIT/check_rules.py" "$ROOT" --copies-only >/dev/null 2>&1 && ok "规则副本与真本一致" || warn "规则副本与真本不一致——跑 python3 $TOOLKIT/check_rules.py --copies-only 看明细"
      fi
    fi
  else
    warn "未装 LibreOffice，跳过排版校验（空白页 / 表格跨页查不了）"
    warn "补装：brew install --cask libreoffice"
  fi
else
  echo; info "[3-4/5] 跳过构建"
fi

# ---------- 5. 提交推送 ----------
# SD-227：全量构建把完整版落后轮数清零
[ "$FULL" = 1 ] && echo 0 > build/完整版落后轮数.txt && git add -f build/完整版落后轮数.txt 2>/dev/null
echo; info "[5/5] 提交"
[ -n "$(git status --porcelain)" ] && DIRTY=1   # 全量重建同步的规则副本 / 索引也要提交
if [ "$DIRTY" = 0 ]; then
  warn "工作区无改动，跳过提交（成品已重建）"
  # 没东西可提交，不代表没东西可推——之前的提交可能还堆在本地
  AHEAD="$(git rev-list --count @{u}..HEAD 2>/dev/null || echo 0)"
  if [ "$PUSH" = 1 ] && [ "${AHEAD:-0}" -gt 0 ]; then
    info "本地还有 $AHEAD 条未推送的提交，推送中"
    git push -q origin HEAD || die "推送失败（检查网络，或跑 gh auth status）"
    ok "已推送到 $(git remote get-url origin)"
  elif [ "${AHEAD:-0}" -gt 0 ]; then
    info "--no-push，$AHEAD 条提交仍未推送"
  fi
  if [ -n "$BUILT" ]; then
    echo; ok "Word 成品："
    echo "$BUILT" | while IFS= read -r f; do [ -n "$f" ] && printf '    %s/%s\n' "$ROOT" "$f"; done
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

if [ -n "$BUILT" ]; then
  echo; ok "Word 成品："
  echo "$BUILT" | while IFS= read -r f; do [ -n "$f" ] && printf '    %s/%s\n' "$ROOT" "$f"; done
fi
