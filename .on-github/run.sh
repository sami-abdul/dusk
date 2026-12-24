# Made by run-on-github. What it prints goes into files that come back, not into the public log.
export OUT="$RUNNER_TEMP/out"
mkdir -p "$OUT"
git grep -lzF '@CHECKOUT@' | xargs -0 -r sed -i "s|@CHECKOUT@|$PWD|g"
exec 3>&1 > "$OUT/getting-ready.txt" 2>&1
fail() { echo "$1" > "$OUT/not-started.txt"; exit 0; }
try() { timeout --kill-after=10 5m "$@" || fail "$* failed or took over 5 minutes"; }
try npm install --global --prefix "$HOME/.local" pnpm@10.34.7
export PATH="$HOME/.local/bin:$PATH"
try pnpm install --frozen-lockfile --prefer-offline
try pnpm build
unset READ_TOKEN
for chrome in google-chrome chromium; do [ -n "${CHROME_BIN:-}" ] || CHROME_BIN=$(command -v $chrome); done
export CHROME_BIN CI=true
mapfile -d '' words < .on-github/words
name='$OUT'; words=("${words[@]//"$name"/$OUT}")
echo 'the script starts' >&3
# GitHub waits for everyone who holds its log open, so nothing that the script leaves running may have it.
exec 3>&-
SECONDS=0
timeout --kill-after=20 30m "${words[@]}" > "$OUT/printed.txt" 2>&1
code=$?
[ $SECONDS -lt 1800 ] || echo 'run-on-github: this is where it was ended, after 30 minutes' >> "$OUT/printed.txt"
echo $code > "$OUT/ended-with.txt"
find "$OUT" -iname '*.png' -print0 > "$RUNNER_TEMP/pictures"
[ ! -s "$RUNNER_TEMP/pictures" ] || timeout 3m npm install --no-audit --no-fund --prefix "$RUNNER_TEMP/webp" sharp@0.35.6 &&
  timeout 4m node .on-github/webp.mjs "$RUNNER_TEMP/webp" < "$RUNNER_TEMP/pictures"
