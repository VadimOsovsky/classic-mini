#!/bin/sh
# Start or stop the Classic Mini USB bridge from the MiSTer Scripts menu.
set -eu
umask 077
state=/tmp/famicom-usb-bridge
mkdir -p "$state"
exec 9>"$state/lock"
if ! flock -n 9; then echo "Classic Mini USB bridge is busy."; exit 1; fi

worker="/media/fat/linux/classic-mini/classic_mini.py"
is_running() {
    case "${pid:-}" in
        ''|*[!0-9]*) return 1 ;;
    esac
    [ -r "/proc/$pid/cmdline" ] &&
        tr '\000' '\n' <"/proc/$pid/cmdline" | grep -Fxq "$worker"
}

pid=
if [ -f "$state/pid" ]; then read -r pid <"$state/pid" || :; fi
if is_running; then
    if [ "${1:-}" = --start ]; then exit 0; fi
    kill -TERM "$pid"
    for i in 1 2 3 4 5; do
        if ! is_running; then break; fi
        sleep 1
    done
    if is_running; then echo "Classic Mini USB bridge is still stopping."; exit 1; fi
    rm -f "$state/pid"
    echo "Classic Mini USB bridge stopped."
    exit 0
fi
if [ "${1:-}" = --stop ]; then exit 0; fi

# The watcher handles hotplug. Only the Python worker owns input devices.
if [ -s "$state/log" ]; then cp "$state/log" "$state/previous.log"; fi
setsid python3 -B -u "$worker" "${1:-}" </dev/null >"$state/log" 2>&1 9>&- &
pid=$!
echo "$pid" >"$state/pid"
for i in $(seq 1 90); do
    if is_running && grep -Fq 'Classic Mini pad ready:' "$state/log"; then
        echo "Classic Mini USB bridge is running. Run this script again to stop it."
        exit 0
    fi
    if ! kill -0 "$pid" 2>/dev/null; then break; fi
    sleep 0.2
done
if is_running; then kill -TERM "$pid"; fi
cat "$state/log"
echo "Check that the Mini with Hakchi is powered and connected to this MiSTer."
exit 1

