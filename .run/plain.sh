#!/bin/bash
# Runs the part `plain` once in each setup without the history reader, the newest T3 on either side.
set -u
node scripts/t3-check/check.mjs plain --dusk . --laptop nightly --studio latest --out "$OUT/nightly-here" 2>&1
a=$?
node scripts/t3-check/check.mjs plain --dusk . --laptop latest --studio nightly --out "$OUT/nightly-there" 2>&1
b=$?
echo "ended $a and $b"
[ $a -eq 0 ] && [ $b -eq 0 ]
