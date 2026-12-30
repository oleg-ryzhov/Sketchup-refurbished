#!/bin/sh
# Everything at once: kernel tests plus the browser suite in four parallel shards.
#   test/run.sh          Chromium
#   test/run.sh webkit   WebKitGTK, the engine Safari is built on (needs webkit2gtk-driver, xvfb and xdotool)
cd "$(dirname "$0")/.." && node build.mjs && export NODE_PATH=$(npm root -g) BROWSER=$1
T=$(mktemp -d); for i in 0 1 2 3; do (SHARD=$i/4 node test/ui.test.mjs > $T/$i 2>&1; echo $? > $T/$i.rc) & done
if [ -z "$1" ]; then (node test/extra.test.mjs > $T/5 2>&1; echo $? > $T/5.rc) & node test/kernel.test.mjs; else true; fi
K=$?; wait; cat $T/[0-5]; R=$(cat $T/*.rc | sort -n | tail -1); rm -r "$T"; [ $K -eq 0 ] && [ $R -eq 0 ]
