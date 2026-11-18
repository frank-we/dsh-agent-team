#!/bin/bash
# 给当前工作树补齐被 .gitignore 排除的依赖（软链）。
# 只创建软链，绝不删除任何已存在的真实目录。
set -eu

die() { echo "错误: $*" >&2; exit 1; }

root=$(git rev-parse --show-toplevel 2>/dev/null) || die "当前目录不在 git 仓库内"
primary=$(git worktree list --porcelain | sed -n 's/^worktree //p' | head -1)
[ -n "$primary" ] || die "无法解析主工作树"

echo "当前树:   $root"
echo "主工作树: $primary"
echo

if [ "$root" = "$primary" ]; then
  echo "本树即主工作树，无需补链。"
  exit 0
fi

link() {
  name=$1
  src=$2
  dst=$3

  if [ ! -e "$src" ]; then
    echo "  [跳过] ${name}：来源不存在 $src"
    return 2
  fi

  if [ -L "$dst" ]; then
    cur=$(readlink "$dst")
    if [ "$cur" = "$src" ]; then
      echo "  [就绪] $name -> $src"
      return 0
    fi
    if [ ! -e "$dst" ]; then
      rm -f "$dst"
      ln -s "$src" "$dst"
      echo "  [修复] ${name}：指向失效目标，已重建 -> $src"
      return 0
    fi
    echo "  [冲突] ${name}：已存在软链但指向 $cur"
    echo "         如需切换：rm \"$dst\" && ln -s \"$src\" \"$dst\""
    return 2
  fi

  if [ -e "$dst" ]; then
    echo "  [保留] ${name}：已存在真实目录，不覆盖（本脚本不删除数据）"
    return 2
  fi

  mkdir -p "$(dirname "$dst")"
  ln -s "$src" "$dst"
  echo "  [新建] $name -> $src"
  return 0
}

node_modules_src=${DSH_AGENT_TEAM_NODE_MODULES:-$primary/node_modules}

echo "补齐被忽略的路径："
link "node_modules" "$node_modules_src" "$root/node_modules" || true

echo
echo "注意：node_modules 为多树共享。需独立依赖时：DSH_AGENT_TEAM_NODE_MODULES=/path/to/copy $0"
