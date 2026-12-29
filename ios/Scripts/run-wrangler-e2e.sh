#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "$0")/../.." && pwd)
web="$root/web"
deps="${WEB_DIR:-$web}/node_modules"
if [[ ! -x "$deps/.bin/wrangler" && -z "${WEB_DIR:-}" ]]; then
    deps="$(dirname "$(git -C "$root" rev-parse --path-format=absolute --git-common-dir)")/web/node_modules"
fi
if [[ ! -x "$deps/.bin/wrangler" ]]; then
    echo "Run npm ci in web/ or set WEB_DIR to a web checkout with dependencies installed." >&2
    exit 1
fi
deps=$(cd "$deps" && pwd)
tmp=$(mktemp -d "${TMPDIR:-/tmp}/gv-wrangler.XXXXXXXX")
pid=
cleanup() {
    trap - EXIT INT TERM
    if [[ -n "$pid" ]]; then
        kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
        for ((i=0; i<50; i++)); do
            kill -0 -- "-$pid" 2>/dev/null || break
            sleep 0.1
        done
        kill -KILL -- "-$pid" 2>/dev/null || true
        wait "$pid" 2>/dev/null || true
    fi
    rm -rf "$tmp"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

export GV_OWNER_EMAIL=owner@example.com GV_OWNER_PASSWORD=owner-e2e-password-123456
port=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()')
export GV_WRANGLER_URL="http://127.0.0.1:$port"
cd "$tmp"
cp -R "$web"/{worker,shared,src,wrangler.jsonc,package.json} .
mkdir dist node_modules
touch dist/index.html
ln -s "$deps"/* "$deps/.bin" node_modules/
cat > local.ts <<'WORKER'
import { UserVault as Vault } from "./worker/index";
export { default, Directory } from "./worker/index";

export class UserVault extends Vault {
  protected upstream = async (request: Request) => {
    if (request.url === "https://api.schoology.com/v1/users/me" &&
        request.headers.get("Authorization")?.includes('oauth_consumer_key="beta"')) {
      return Response.json({ uid: "student-beta" });
    }
    return new Response(null, { status: 403 });
  };
}
WORKER

TMPDIR="$tmp" HOME="$tmp" WRANGLER_SEND_METRICS=false npm_config_offline=true \
    python3 -c 'import os,sys; os.setsid(); os.execvp(sys.argv[1],sys.argv[1:])' \
    npx --no-install wrangler dev local.ts --local --ip 127.0.0.1 --port "$port" \
    --persist-to "$tmp/state" --var "OWNER_EMAIL:$GV_OWNER_EMAIL" \
    --var "OWNER_PASSWORD:$GV_OWNER_PASSWORD" --var "MASTER_VAULT_SECRET:$(openssl rand -hex 32)" \
    --var ADMIN_ENABLED:1 --var DEV_AUTH_MODE:1 >wrangler.log 2>&1 &
pid=$!
deadline=$((SECONDS + 30))
until [[ $(curl --noproxy '*' -s --max-time 1 -o /dev/null -w '%{http_code}' "$GV_WRANGLER_URL/api/status") == 200 ]]; do
    if ! kill -0 "$pid" 2>/dev/null || (( SECONDS >= deadline )); then
        echo "Local Wrangler failed to start." >&2
        grep -iE 'error|failed|unsupported' wrangler.log >&2 || true
        exit 1
    fi
    sleep 0.2
done

cd "$root/ios/GradeCore"
TMPDIR="$tmp" swift test --scratch-path "$tmp/build" --filter WranglerIntegrationTests
