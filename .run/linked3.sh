set -eu
cp "$(dirname "$0")/linked3.mjs" scripts/linked.mjs
sed -i "/for await (const part of process.stdin) question += part;/a\  fs.appendFileSync('/rig-agent/checked.jsonl', JSON.stringify(question)+String.fromCharCode(10));" scripts/t3-rig/machine/codex.mjs
node scripts/linked.mjs
