#!/bin/bash
# 给当前树补齐被 .gitignore 排除的依赖与生成物：node_modules 软链、harness 包软链、facade marker。
# 只创建软链与本树内的生成文件，绝不删除任何已存在的真实目录。
#
# 三件事组合两个既有生产者，缺一件的表现是「所有会 boot preset 的 spec 一起红」而 tsc／五道门全绿：
#   ① node_modules：linked worktree 共享主检出（本脚本首次建链）
#   ② harness 包软链：roster 健康检查沿 node_modules 往上走，缺了就 `never started`
#   ③ .generated-harness ＋ 三份 facade：缺了 check:facades 直接 ENOENT
# 「共享还是自有」必须在 ① 之后判：本仓本地的 post-checkout 钩子会先把 node_modules 链好，
# 但钩子缺席时（关闭 hooksPath 的新工作树）本树一开始什么都没有，判早了就会把刚建的软链当自有目录，
# 于是把包链接写进主检出（写穿）。
set -eu

die() { echo "错误: $*" >&2; exit 1; }

root=$(git rev-parse --show-toplevel 2>/dev/null) || die "当前目录不在 git 仓库内"
primary=$(git worktree list --porcelain | sed -n 's/^worktree //p' | head -1)
[ -n "$primary" ] || die "无法解析主工作树"

echo "当前树:   $root"
echo "主工作树: $primary"
echo

count_links() { ls -1 "$root/node_modules/@deepseek-ai" 2>/dev/null | wc -l | tr -d ' '; }

node_modules_src=${DSH_AGENT_TEAM_NODE_MODULES:-$primary/node_modules}

# 依赖来源只有三种诚实结局：本树自有真实目录（克隆／主检出）、本树指向共享（工作树）、
# 本树没有。第二种由本脚本首次建链；来源缺失或指向别的目标一律非 0，不吞成成功。
echo "补齐被忽略的路径："
if [ -L "$root/node_modules" ]; then
  cur=$(readlink "$root/node_modules")
  if [ ! -e "$root/node_modules" ]; then
    rm -f "$root/node_modules"
    [ -d "$node_modules_src" ] || die "共享依赖来源不存在：${node_modules_src}（先准备来源，本脚本不装依赖）"
    ln -s "$node_modules_src" "$root/node_modules"
    echo "  [修复] node_modules：指向失效目标，已重建 -> $node_modules_src"
  elif [ "$cur" != "$node_modules_src" ]; then
    echo "  [冲突] node_modules 已指向 ${cur}，与主工作树来源 ${node_modules_src} 不同"
    echo "         如需切换：rm \"$root/node_modules\" && ln -s \"$node_modules_src\" \"$root/node_modules\""
    die "依赖来源冲突：不覆盖既有链接"
  else
    echo "  [就绪] node_modules -> $cur"
  fi
elif [ -d "$root/node_modules" ]; then
  echo "  [本树自有] node_modules：真实目录（不覆盖，也不替换成链接）"
else
  [ -d "$node_modules_src" ] || die "node_modules 不存在且共享来源不存在：先在本树装依赖（corepack pnpm install），本脚本不装依赖也不造空目录"
  mkdir -p "$(dirname "$root/node_modules")"
  ln -s "$node_modules_src" "$root/node_modules"
  echo "  [新建] node_modules -> $node_modules_src"
fi

# 建链之后才判共享：无 hook 的新工作树一开始根本没有 node_modules，判早了就会把刚建的软链
# 当成自有目录，于是把包链接写进主检出（写穿）。
if [ -L "$root/node_modules" ]; then
  echo "依赖模式：共享（$(readlink "$root/node_modules")）"
  echo "harness 软链：[不写] 共享 node_modules 由来源树持有"
  [ -e "$root/node_modules/@deepseek-ai/dsh-fs-local" ] \
    || die "共享 node_modules 缺 harness 包链接：先在来源树 $node_modules_src 准备，不在本树修它"
else
  echo "依赖模式：本树自有"
  before=$(count_links)
  node "$root/scripts/link-harness-packages.mjs" || die "harness 软链补齐失败：不吞生产者错误"
  echo "harness 软链：@deepseek-ai ${before} -> $(count_links) 条（$root/node_modules/@deepseek-ai）"
fi

node "$root/scripts/sync-paths.mjs" || die "facade／marker 生成失败"
echo "生成物：.generated-harness=$(tr -d '\n' < "$root/.generated-harness") ＋ 三份 tsconfig facade（本树内真实文件）"

# 构建产物不在本脚本职责内（53 §1／§4：pnpm install 与构建是操作者前置，未构建造成的 preset 失败
# 记 fixture 前置）。`@contexera/dsh-agent-team/*` 的 exports 指向 lib/*.js，缺 lib 时 boot 与缺软链同形，
# 所以这里如实报出来，不让「准备完成」被读成「可 boot」。
if [ -f "$root/packages/agent-team/lib/index.js" ]; then
  echo "构建产物：[在位] packages/agent-team/lib（本脚本不校验与 src 是否同版）"
else
  echo "构建产物：[缺] packages/agent-team/lib 不存在 —— boot 前需先 npm run build（本脚本不构建）"
fi

echo
echo "准备完成：@deepseek-ai $(count_links) 条｜marker 在位｜facade 由 sync-paths 写出"
echo "rc=0 不是就绪：跑一次 node scripts/sync-paths.mjs --check 与一个会 boot preset 的 spec 才算。"
echo "注意：node_modules 为多树共享。需独立依赖时：DSH_AGENT_TEAM_NODE_MODULES=/path/to/copy $0"
