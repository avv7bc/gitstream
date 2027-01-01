#!/usr/bin/env bash
# Скриншот GitStream (vite dev + мок Tauri) в headless Chrome.
#
#   scripts/skin-shot.sh <port> <skin> <variant> <out.png> [preset|act-строка] [WxH]
#
#   port     — порт запущенного `npx vite --port <port> --strictPort`
#   skin     — id скина (default, graphite, …); variant — light | dark | system
#   preset   — имя пресета из src/dev/scenario.ts (home, commit, wt-file, …)
#              или act-строка ("wait:800|key:ctrl+k"); по умолчанию home
#   WxH      — размер окна, по умолчанию 1440x900
#
# Доп. URL-параметры можно передать через EXTRA_QUERY, напр. EXTRA_QUERY="lang=ru".
# Бюджет виртуального времени — VTB (мс, по умолчанию 15000).
set -euo pipefail

if [[ $# -lt 4 ]]; then
  sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'
  exit 2
fi

PORT="$1"; SKIN="$2"; VARIANT="$3"; OUT="$4"
SCEN="${5:-home}"; SIZE="${6:-1440x900}"
W="${SIZE%x*}"; H="${SIZE#*x}"
VTB="${VTB:-15000}"
CHROME="${CHROME:-/usr/bin/google-chrome}"

urlencode() { python3 -c 'import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1],safe=""))' "$1"; }

if [[ "$SCEN" == *:* || "$SCEN" == *"|"* ]]; then
  SQ="act=$(urlencode "$SCEN")"
else
  SQ="preset=$(urlencode "$SCEN")"
fi
URL="http://localhost:${PORT}/?skin=$(urlencode "$SKIN")&variant=$(urlencode "$VARIANT")&${SQ}"
[[ -n "${EXTRA_QUERY:-}" ]] && URL="${URL}&${EXTRA_QUERY}"

if ! curl -sf -o /dev/null "http://localhost:${PORT}/"; then
  echo "skin-shot: dev-сервер на порту ${PORT} не отвечает" >&2
  exit 1
fi

PROFILE="$(mktemp -d /tmp/gitstream-shot-profile.XXXXXX)"
trap 'rm -rf "$PROFILE"' EXIT
mkdir -p "$(dirname "$OUT")"
OUT_ABS="$(cd "$(dirname "$OUT")" && pwd)/$(basename "$OUT")"
rm -f "$OUT_ABS"

"$CHROME" --headless=new --disable-gpu --no-first-run --no-default-browser-check \
  --hide-scrollbars --force-device-scale-factor=1 --user-data-dir="$PROFILE" \
  --window-size="${W},${H}" --virtual-time-budget="$VTB" \
  --screenshot="$OUT_ABS" "$URL" >/dev/null 2>&1 || true

if [[ ! -s "$OUT_ABS" ]]; then
  echo "skin-shot: скриншот не создан ($URL)" >&2
  exit 1
fi
echo "$OUT_ABS  <=  $URL"

# Контроль: тот же URL ещё раз с --dump-dom — сценарий отработал? нет ли
# оверлея ошибки Vite (битый CSS/TS у соседнего агента)? SKIP_CHECK=1 — пропустить.
if [[ "${SKIP_CHECK:-0}" != "1" ]]; then
  rm -rf "$PROFILE"; mkdir -p "$PROFILE"
  DOM="$("$CHROME" --headless=new --disable-gpu --no-first-run --no-default-browser-check \
    --user-data-dir="$PROFILE" --window-size="${W},${H}" --virtual-time-budget="$VTB" \
    --dump-dom "$URL" 2>/dev/null || true)"
  status=0
  if grep -q "vite-error-overlay" <<<"$DOM"; then
    echo "skin-shot: WARNING — на странице оверлей ошибки Vite (см. лог dev-сервера)" >&2; status=3
  fi
  if ! grep -q 'class="app-layout' <<<"$DOM"; then
    echo "skin-shot: WARNING — приложение не смонтировалось (.app-layout нет в DOM)" >&2; status=3
  fi
  if err="$(grep -o 'data-mock-act-error="[^"]*"' <<<"$DOM")"; then
    echo "skin-shot: WARNING — шаг сценария не выполнен: $err" >&2; status=3
  fi
  if ! grep -q 'data-mock-act="\(done\|none\)"' <<<"$DOM"; then
    echo "skin-shot: WARNING — сценарий не завершился за VTB=${VTB} мс" >&2; status=3
  fi
  exit $status
fi
