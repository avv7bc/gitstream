#!/usr/bin/env bash
# Проверка фокуса в Cinnamon. Нужны Xvfb, Muffin, XApp с Python GI, xdotool и wmctrl.
# npm run build && cargo build --manifest-path src-tauri/Cargo.toml --features tauri/custom-protocol
# scripts/test-tray-x11.sh [путь к бинарнику GitStream]
set -euo pipefail

app=${1:-"$(dirname "$0")/../src-tauri/target/debug/gitstream"}
profile=$(mktemp -d)
cleanup() {
  if [[ $? != 0 ]]; then cat "$profile/session.log" >&2; fi
  # Портал документов отключает свой том после остановки D-Bus.
  for _ in {1..50}; do
    mountpoint -q "$profile/doc" || break
    sleep 0.1
  done
  rm -r --one-file-system "$profile"
}
trap cleanup EXIT

# Отдельные дисплей, шина и профиль исключают взаимодействие с рабочим GitStream.
env -i PATH="$PATH" LANG=C.UTF-8 HOME="$profile" XDG_RUNTIME_DIR="$profile" \
  XDG_CURRENT_DESKTOP=X-Cinnamon GSETTINGS_BACKEND=memory LIBGL_ALWAYS_SOFTWARE=1 \
  xvfb-run -a dbus-run-session -- timeout 45 bash -eu -o pipefail -s -- "$app" \
  2>"$profile/session.log" <<'SESSION'
trap 'kill $(jobs -p) 2>/dev/null || true' EXIT
wait_for() {
  for _ in {1..100}; do
    if "$@" >/dev/null 2>&1; then return; fi
    sleep 0.05
  done
  echo "Не выполнено условие $*" >&2
  return 1
}

muffin --sm-disable --x11 &
wait_for wmctrl -m
# Монитор панели запускает настоящий xapp-sn-watcher. Второе окно получает
# ввод позже GitStream, чтобы оконный менеджер отклонял устаревшие запросы.
/usr/bin/python3 - <<'PY' &
import gi
gi.require_version("Gtk", "3.0")
gi.require_version("XApp", "1.0")
from gi.repository import GLib, Gtk, XApp
GLib.set_prgname("cinnamon")
monitor = XApp.StatusIconMonitor.new()
window = Gtk.Window(title="OtherWindow")
window.show_all()
Gtk.main()
PY
watcher_ready() {
  busctl --user get-property org.kde.StatusNotifierWatcher /StatusNotifierWatcher \
    org.kde.StatusNotifierWatcher IsStatusNotifierHostRegistered | grep -q true
}
wait_for watcher_ready
"$1" &
icon=(org.x.StatusIcon.xapp_sn_watcher /org/x/StatusIcon/Icon org.x.StatusIcon)
icon_ready() { busctl --user get-property "${icon[@]}" TooltipText | grep -q GitStream; }
wait_for icon_ready
main=$(xdotool search --onlyvisible --class '^Gitstream$')
other=$(xdotool search --onlyvisible --name '^OtherWindow$')
focused() { [[ $(xdotool getactivewindow) == "$1" ]]; }
window_state() { xprop -id "$main" WM_STATE | grep -q "$1"; }
click_icon() {
  for event in ButtonPress ButtonRelease; do
    timestamp=$(awk '{printf "%.0f", ($1 * 1000) % 4294967296}' /proc/uptime)
    busctl --user call "${icon[@]}" "$event" iiuui 100 900 "$1" "$timestamp" 3
  done
}

for state in Normal Iconic Withdrawn; do
  xdotool windowactivate --sync "$main" key Shift_L
  case "$state" in
    Iconic) xdotool windowminimize "$main" ;;
    Withdrawn) wmctrl -ic "$main" ;;
  esac
  wait_for window_state "$state"
  xdotool windowactivate --sync "$other" key Shift_L
  wait_for focused "$other"
  click_icon 1
  wait_for focused "$main"
  echo "OK $state"
done
menu_open() { busctl --user get-property "${icon[@]}" SecondaryMenuIsOpen | grep -q true; }
click_icon 3
wait_for menu_open
echo "OK menu"
SESSION
