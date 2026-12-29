set -eu
cd "$(dirname "$0")"
mkdir -p artifacts
cp backup.html artifacts/
../web/node_modules/.bin/esbuild backup.ts --bundle --outfile=artifacts/backup.js --minify
