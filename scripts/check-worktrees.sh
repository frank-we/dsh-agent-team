#!/bin/bash
# 巡检所有工作树：分支、HEAD、脏文件，并两两比对已跟踪改动路径。
# 两棵树同时改同一批文件时以非零退出码结束——这是动手前唯一的撞车信号。
set -u

warn=0
w() { warn=$((warn + 1)); echo "$@"; }

common_dir=$(git rev-parse --git-common-dir 2>/dev/null) || { echo "当前目录不在 git 仓库内" >&2; exit 2; }

tmp=$(mktemp -d 2>/dev/null) || { echo "无法创建临时目录" >&2; exit 2; }
trap 'rm -rf "$tmp"' EXIT

dirs=()
branches=()
while IFS= read -r line; do
  case "$line" in
    "worktree "*) dirs[${#dirs[@]}]=${line#worktree } ;;
    "branch refs/heads/"*) branches[${#branches[@]}]=${line#branch refs/heads/} ;;
    "detached"*) branches[${#branches[@]}]=- ;;
  esac
done < <(git worktree list --porcelain)

n=${#dirs[@]}
[ "$n" -gt 0 ] || { echo "没有任何工作树" >&2; exit 2; }

echo "共同对象库: $common_dir"
echo "工作树: $n 个"
echo

i=0
while [ "$i" -lt "$n" ]; do
  dir=${dirs[$i]}
  br=${branches[$i]:--}
  [ -n "$br" ] || br=-

  if [ ! -d "$dir" ]; then
    echo "[$((i + 1))] $dir"
    echo "    目录不存在（可用 git worktree prune 清理）"
    echo
    i=$((i + 1))
    continue
  fi

  head=$(git -C "$dir" rev-parse --short HEAD 2>/dev/null || echo "unborn")
  tracked=$(git -C "$dir" diff --name-only HEAD 2>/dev/null | sort -u)
  untracked_n=$(git -C "$dir" ls-files --others --exclude-standard 2>/dev/null | wc -l | tr -d ' ')
  if [ -n "$tracked" ]; then
    tracked_n=$(printf '%s\n' "$tracked" | wc -l | tr -d ' ')
  else
    tracked_n=0
  fi

  printf '[%d] %s\n' "$((i + 1))" "$dir"
  printf '    分支 %-28s HEAD %s\n' "$br" "$head"
  printf '    已跟踪改动 %s · 未跟踪 %s\n' "$tracked_n" "$untracked_n"

  if [ -n "$tracked" ]; then
    printf '%s\n' "$tracked" > "$tmp/w$i"
    printf '%s\n' "$tracked" | sed -n '1,8s/^/      /p'
    if [ "$tracked_n" -gt 8 ]; then
      echo "      …（另有 $((tracked_n - 8)) 个）"
    fi
  else
    : > "$tmp/w$i"
  fi

  if [ "$br" = "main" ] && [ "$tracked_n" -gt 0 ]; then
    w "! 规则 4：main 上有 $tracked_n 个未提交改动（${dir}）"
  fi
  echo
  i=$((i + 1))
done

i=0
while [ "$i" -lt "$n" ]; do
  j=$((i + 1))
  while [ "$j" -lt "$n" ]; do
    hit=$(comm -12 "$tmp/w$i" "$tmp/w$j" 2>/dev/null)
    if [ -n "$hit" ]; then
      k=$(printf '%s\n' "$hit" | wc -l | tr -d ' ')
      w "! 撞车风险：树$((i + 1)) 与 树$((j + 1)) 同时修改了 $k 个文件"
      printf '%s\n' "$hit" | sed 's/^/    /'
    fi
    j=$((j + 1))
  done
  i=$((i + 1))
done

if [ "$warn" -gt 0 ]; then
  echo
  echo "共 $warn 条风险提示。动手前先与对方对齐，或换到不重叠的文件。"
  exit 1
fi

echo "未发现并发写同一批文件的情况。"
exit 0
