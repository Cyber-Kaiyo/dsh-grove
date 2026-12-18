#!/bin/sh
set -eu
# Local, prebuilt tarball installation. Do not change the user's model settings.
base=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
profile=${GROVE_PROFILE:-web}
for tool in node dsh pnpm; do
  command -v "$tool" >/dev/null || { echo "缺少 $tool，请先安装 Node 24.22.3+、DSH 和 pnpm。" >&2; exit 1; }
done
archive="$base/release/dsh-grove-0.4.0.tgz"
if [ "${1:-}" = '--source' ] || [ ! -f "$archive" ]; then
  cd "$base/plugin"
  npm ci --no-audit --no-fund
  npm run build
  mkdir -p "$base/release"
  npm pack --pack-destination "$base/release"
  (cd "$base/release" && sha256sum dsh-grove-0.4.0.tgz > SHA256SUMS)
fi
if [ -f "$base/release/SHA256SUMS" ] && [ "${1:-}" != '--source' ]; then
  (cd "$base/release" && sha256sum -c SHA256SUMS)
fi
dsh plugin --profile "$profile" add "$archive"
echo "Grove 已安装到 $profile。重启 dsh --profile $profile 后打开侧栏的 Grove · 知识树。"
