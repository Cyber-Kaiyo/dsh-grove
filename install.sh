#!/bin/sh
set -eu
# Keep offline installation local; --online pins a Git commit for DSH updates.
base=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
profile=${GROVE_PROFILE:-web}
for tool in node dsh pnpm; do
  command -v "$tool" >/dev/null || { echo "缺少 $tool，请先安装 Node 24.22.3+、DSH 和 pnpm。" >&2; exit 1; }
done
version=0.5.1
if [ "${1:-}" = '--online' ]; then
  repo=https://github.com/Cyber-Kaiyo/dsh-grove.git
  ref="refs/tags/v${version}"
  refs=$(git ls-remote --exit-code "$repo" "$ref" "${ref}^{}")
  commit=$(printf '%s\n' "$refs" | awk -v ref="$ref" '$2 == ref { tag = $1 } $2 == ref "^{}" { sha = $1 } END { print sha ? sha : tag }')
  printf '%s\n' "$commit" | grep -Eq '^[0-9a-f]{40}$' || { echo "无法解析 ${ref}" >&2; exit 1; }
  exec dsh plugin --profile "$profile" add "git+${repo}#${commit}"
fi
archive="$base/release/dsh-grove-${version}.tgz"
if [ "${1:-}" = '--source' ] || [ ! -f "$archive" ]; then
  cd "$base/plugin"
  npm ci --no-audit --no-fund
  npm run build
  mkdir -p "$base/release"
  npm pack --pack-destination "$base/release"
  (cd "$base/release" && sha256sum "${archive##*/}" > SHA256SUMS)
fi
if [ -f "$base/release/SHA256SUMS" ] && [ "${1:-}" != '--source' ]; then
  (cd "$base/release" && sha256sum -c SHA256SUMS)
fi
dsh plugin --profile "$profile" add "$archive"
echo "Grove 已安装到 ${profile}。重启对应的 DSH 实例后打开侧栏的 Grove · 知识树。"
