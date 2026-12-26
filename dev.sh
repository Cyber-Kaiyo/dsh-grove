#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
name=dsh-grove
inside() { podman exec "$name" "$@"; }
control() { inside node /opt/scripts/web-control.mjs "$@"; }
bootstrap() {
  if ! podman container exists "$name"; then
    podman run -d --name "$name" --init \
      -v "$PWD/plugin:/opt/grove" -v "$PWD/example:/projects/example" \
      -v "$PWD/scripts:/opt/scripts:ro" \
      -v dsh-grove-modules:/opt/grove/node_modules -v dsh-grove-home:/root \
      -w /opt/grove -p 127.0.0.1:17465:17465 docker.io/library/node:24-bookworm-slim sleep infinity
  elif [[ $(podman inspect --format '{{.State.Running}}' "$name") != true ]]; then
    podman start "$name"
  fi
  if ! inside sh -c 'command -v chromium && command -v git' >/dev/null; then
    inside apt-get update
    podman exec -e DEBIAN_FRONTEND=noninteractive "$name" apt-get install -y --no-install-recommends git ca-certificates ripgrep chromium fonts-noto-cjk
  fi
  local target=${DSH_VERSION:-0.4.0-alpha.1}
  if ! inside which pnpm >/dev/null || [[ $(inside dsh --version 2>/dev/null) != *"$target"* ]]; then
    inside npm install -g --no-audit --no-fund pnpm@10.32.1 "@deepseek-ai/dsh@$target"
  fi
  inside npm ci --no-fund --no-audit
  inside npm run build
  inside dsh plugin --profile web add link:/opt/grove
}
start() {
  [[ -f .key ]] || { echo '请按 README 填写 .key' >&2; exit 1; }
  if ! podman container exists "$name"; then bootstrap; fi
  if [[ $(podman inspect --format '{{.State.Running}}' "$name") != true ]]; then podman start "$name"; fi
  if control status >/dev/null; then control status; return; fi
  podman exec -i "$name" node /opt/scripts/start.mjs < .key
  control ready
}
case "${1:-start}" in
  setup) bootstrap ;;
  start) start ;;
  open)
    start
    url=$(control open)
    if command -v open >/dev/null; then open "$url"
    elif command -v xdg-open >/dev/null; then xdg-open "$url"
    else echo '无图形桌面。请在私人终端运行 ./dev.sh url。'; fi ;;
  url) control open; echo ;;
  stop) control stop ;;
  restart) control stop; start ;;
  status) control status ;;
  build) inside npm run build ;;
  test) inside npm test ;;
  browser) inside npm run e2e ;;
  live) podman exec -e GROVE_LIVE=1 "$name" npm run e2e ;;
  backup)
    umask 077
    mkdir -p backups
    backup_file="grove-$(date +%Y%m%d%H%M%S).sqlite"
    inside node /opt/scripts/backup.mjs "/tmp/$backup_file"
    podman cp "$name:/tmp/$backup_file" "backups/$backup_file"
    inside rm -- "/tmp/$backup_file"
    echo "已保存到 backups/$backup_file" ;;
  release)
    diff -ru plugin/locale locale
    inside npm run build
    inside npm test
    version=$(inside node -p 'require("./package.json").version')
    inside npm pack --pack-destination /tmp
    mkdir -p release
    podman cp "$name:/tmp/dsh-grove-$version.tgz" release/
    podman exec -w /tmp "$name" sha256sum "dsh-grove-$version.tgz" > release/SHA256SUMS
    COPYFILE_DISABLE=1 tar -czf "release/grove-linux-$version.tar.gz" \
      install.sh README.md LICENSE CITATION.cff plugin/NOTICE.md plugin/icon.png docs/development.md docs/guide.md docs/batch.md release/SHA256SUMS "release/dsh-grove-$version.tgz" \
      docs/grove.png docs/session.png docs/example-report.md \
      example/README.md example/SKILL.md example/grove-28.json example/src/cart.ts example/src/receipt.ts ;;
  check-release)
    version=$(inside node -p 'require("./package.json").version')
    podman cp "release/grove-linux-$version.tar.gz" "$name:/tmp/grove-release.tar.gz"
    check_dir=$(inside mktemp -d /tmp/grove-dist.XXXXXXXX)
    inside tar -xzf /tmp/grove-release.tar.gz -C "$check_dir"
    inside node tests/release.mjs "$check_dir" ;;
  *) echo '用法 ./dev.sh {setup|start|open|url|stop|restart|status|build|test|browser|live|backup|release|check-release}'; exit 2 ;;
esac
