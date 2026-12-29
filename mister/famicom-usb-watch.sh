#!/bin/sh
set -eu
umask 077
exec 8>/tmp/famicom-usb-watch.lock
flock -n 8 || exit 0
echo $$ >/tmp/famicom-usb-watch.pid
# Keep the tablet feed available even with no USB console.
tablet=/media/fat/linux/classic-mini/tablet.py
python3 -B -u "$tablet" </dev/null >/tmp/classic-mini-tablet.log 2>&1 8>&- &
feed=$!
worker=
cleanup() {
    if [ -n "$worker" ]; then kill "$worker" 2>/dev/null || :; fi
    kill "$feed" 2>/dev/null || :
}
trap cleanup EXIT
trap 'exit 0' TERM INT
while :; do
    python3 -B -u /media/fat/linux/classic-mini/classic_mini.py --watch 8>&- &
    worker=$!
    wait "$worker" || :
    worker=
    sleep 1
done
