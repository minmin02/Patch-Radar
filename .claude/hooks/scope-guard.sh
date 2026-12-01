#!/bin/sh
# PreToolUse(Edit|Write): 워커 워크트리의 브랜치 이름으로 수정 가능 범위를 강제한다. 차단 시 exit 2.
# 브랜치 접두어 → 허용 경로. 그 외 브랜치(dev, main 등)는 제한 없음.
# ponytail: Bash로 쓰는 파일은 막지 못한다. 병합 전 reviewer가 git diff --name-only로 다시 확인.
in=$(cat)
path=$(printf '%s' "$in" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("tool_input",{}).get("file_path",""))')
cwd=$(printf '%s' "$in" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("cwd") or ".")')
[ -n "$path" ] || exit 0
top=$(git -C "$cwd" rev-parse --show-toplevel 2>/dev/null) || exit 0
branch=$(git -C "$top" branch --show-current 2>/dev/null)
rel=${path#"$top"/}

case "$branch" in
  research-*)      allow="docs/research/" ;;
  contracts-*)     allow="contracts/ PROJECT_PLAN.md" ;;
  ops-*)           allow="render.yaml .github/ Makefile docker-compose" ;;
  web-*)           allow="web/" ;;
  collector-svc-*|release-svc-*|summary-svc-*|vuln-svc-*|relation-svc-*|notify-svc-*)
                   allow="services/${branch%-svc-*}-svc/" ;;
  *) exit 0 ;;
esac

for a in $allow; do
  case "$rel" in "$a"*) exit 0 ;; esac
done
echo "브랜치 $branch 는 [$allow] 만 수정할 수 있다: $rel. 범위 밖 변경이 필요하면 코디네이터에게 ask로 보고할 것." >&2
exit 2
