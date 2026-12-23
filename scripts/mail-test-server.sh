#!/usr/bin/env bash
# Почтовые серверы для проверки src-tauri/src/mail на живом IMAP/SMTP.
#
#   scripts/mail-test-server.sh        — запустить и напечатать команду тестов
#   scripts/mail-test-server.sh stop   — остановить
#
# Dovecot (папки, MOVE, TLS) и GreenMail (отправка). Порты слушают только 127.0.0.1.
set -euo pipefail
if [[ "${1:-}" == stop ]]; then
  docker rm -f gitstream-dovecot gitstream-greenmail >/dev/null
  exit
fi
docker rm -f gitstream-dovecot gitstream-greenmail >/dev/null 2>&1 || true
docker run -d --name gitstream-dovecot -e USER_PASSWORD='{plain}pass' \
  -p 127.0.0.1:21143:31143 -p 127.0.0.1:21993:31993 \
  -v "$(cd "$(dirname "$0")" && pwd)/mail-test-dovecot.conf:/etc/dovecot/conf.d/99-test.conf:ro" \
  dovecot/dovecot:latest >/dev/null
docker run -d --name gitstream-greenmail -p 127.0.0.1:23025:3025 -p 127.0.0.1:23143:3143 \
  -e GREENMAIL_OPTS='-Dgreenmail.setup.test.all -Dgreenmail.hostname=0.0.0.0 -Dgreenmail.users=alex:pass@acme.io' \
  greenmail/standalone:2.1.3 >/dev/null
echo "cd src-tauri && GS_TEST_IMAP=21143 GS_TEST_IMAPS=21993 GS_TEST_MAIL_IMAP=23143 GS_TEST_MAIL_SMTP=23025 cargo test mail::engine -- --ignored"
