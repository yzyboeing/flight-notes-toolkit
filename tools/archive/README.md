# 已停用的工具（2026-10-21 规则重组 A7）

这些脚本服务于已作废的规则或一次性的迁移，不再被 `sync.sh` 或其他工具调用；留作历史参考，**不要在日常工作中使用**。

| 脚本 | 原用途 | 停用原因 |
|---|---|---|
| abbr_index.py | 生成附录「缩写与术语」 | 1019R6 撤销附录，缩写写在表下注 |
| apply_marks.py / remark_body.py / remark_quickref.py | 早期批量改颜色标记 | 一次性迁移，已完成 |
| audit_cells.py / audit_rules.py | SD-119 / 120 期间的排版审查 | 已由 check_layout / check_struct 取代 |
| blockify.py | 块索引（A-1）结构 | SD-199 / 201 全书取消块索引 |
| book_break.py | 全书预排版分页 | 由 fit_fix 的 P: 记录取代 |
| book_pdf.py / quickref_pdf.py / ipad_build.py | 竖版 / iPad 版 | 只出横版（SD-71） |
| docx2md.py / restructure.py | 早期从 Word 迁到 Markdown 源 | 一次性迁移，已完成 |
| muse_import_check.py | 噜噜（Muse）变更单导入 | 改为噜噜交 git 补丁（SD-181） |
| single_extra.py | 单册追加正文节（SD-116） | 速查改为独立成册（SD-146） |

## 2026-12-05 归档（工程清单 UNU-06）

四库活跃代码、门禁、测试、shell 脚本、launch.json、技能目录均零引用（只在 prompt/archive 旧规则与 CHANGELOG 里出现），移入本目录：closeout.py、diff_body.py、manual_list.py、sandbox.sh、split_table.py、table_diff.py、word_sync.py。要用时从这里拿回 tools/。

## 2026-12-05 归档（SD-297：PDF / 速查 / OneNote 链路停用）

用户 12-05：「onenote 和 pdf 相关后续都不用了你咨询顾问如果能删除就停掉删除」。速查本 11-13 已退役（App 为唯一成品）。
`sync.sh` 改为「校验 + 提交」，`--full` 报错退出。归档前用运行时追踪（深色门禁、`sync.sh --check`、三库测试）与读调用点确认现行入口不调用下列脚本；
其中只读源文件的检查 R5、S4 移进 `check_src.py`，`check_figs` / `check_rules` / `check_linkage` / `check_struct` 改挂 `sync.sh --check`；
它们专有的 K 号移到 `prompt/checks.md`「已停用检查号」节。门禁同版 Word 链（assemble、make_book、build_docx.js）与 qr_directory 保留。

| 脚本 | 原用途 |
|---|---|
| onenote/（含 onenote_conv） | OneNote 写入与转换（11-19 已停更，SD-266）；study.py 的 Word 回滚链一并删除 |
| fit_fix / fixosc / fixw_grow / fixw_lock / t13_lock / t13_post / autow / layout_measure | PDF 实测定宽、压缩、断页 |
| footer_toc_links / page_diff / contact_sheet / figaudit / preview.py | PDF 页脚跳转、变化页对比、缩略图、插图审查、单节 PDF 预览 |
| check_layout / check_splits / check_gaps / check_drift / check_overshrink / check_userpins / verify | PDF 成品检查器 |
| quickref / quickref_auto_sd145 / quickref_sync_hint / check_quickref / check_pair / qr_build.sh / title_map | 速查本（11-13 退役） |
| release.py / lulu_bundle.sh / drive_verify | 出 PDF 基线、噜噜交接包、谷歌云盘复查 |
