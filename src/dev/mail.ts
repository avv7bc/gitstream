// Dev-only IMAP fixture. No credentials leave the browser.
import { gitstreamCommits } from "./fixtures";
const folders = ["INBOX", "Sent", "Drafts", "Archive", "Spam", "Trash"].map((id) => ({
  id,
  name: id,
  role: id.toLowerCase(),
}));
function sample() {
  const sha = gitstreamCommits()[3].short_oid;
  return [
    ["Bitbucket", "[Bitbucket] Сбой сборки в ветке production", "Сборка #2841 · gitstream · " + sha],
    [
      "Илья Вяткин (Jira)",
      "[BACK-4670] Ошибка усечения цены",
      "Проверь, пожалуйста, округление для пары XRP/USD.",
    ],
    ["Vercel", "Join Bitsgap on Vercel", "You have been invited to join the Bitsgap team."],
    [
      "Мария Соколова",
      "План релиза на пятницу",
      "До 14:00 проверяем мобильную версию, затем выкладываем терминал.",
    ],
    ["Bitbucket", "Pull request #143 одобрен", "Все проверки пройдены."],
    ["GitHub", "[gitstream] Release v2.0.3", "Graphite skin and interface improvements"],
    ["Алексей Орлов", "Мобильная версия терминала", "При смене пары данные обновляются корректно."],
    ["Vercel", "Deployment ready", "Preview is ready to review."],
    ["Команда", "Еженедельная встреча", "Встречаемся в четверг в 11:00."],
  ].map(([sender, subject, preview], i) => ({
    uid: i + 1,
    sender,
    subject,
    preview,
    email: "team@example.org",
    folder: "INBOX",
    date: Math.floor(Date.now() / 1000) - i * 4650,
    seen: ![1, 2, 4].includes(i),
    starred: [1, 3].includes(i),
  }));
}
const mailboxes = new Map<string, ReturnType<typeof sample>>();
interface Request {
  type: string;
  search: string;
  folder: string;
  filter: string;
  message?: { uid: number };
  uids?: number[];
  value: boolean;
  destination: string;
}
export function mockMail(id: string, req: Request) {
  if (!mailboxes.has(id)) mailboxes.set(id, id === "personal" ? sample().slice(5) : sample());
  const rows = mailboxes.get(id)!;
  const row = rows.find((m) => m.uid === req.message?.uid);
  switch (req.type) {
    case "sync": {
      const messages = rows.filter(
        (m) =>
          m.folder === req.folder &&
          (!req.search ||
            [m.subject, m.sender, m.preview].join(" ").toLowerCase().includes(req.search.toLowerCase())) &&
          (req.filter === "unseen" ? !m.seen : req.filter === "starred" ? m.starred : true),
      );
      return {
        messages: structuredClone(messages),
        folders,
        validity: 5,
        total: messages.length,
        more: false,
        unread: rows.filter((m) => m.folder === "INBOX" && !m.seen).length,
        next: 10,
      };
    }
    case "body":
      return {
        text: row?.preview,
        html:
          row?.uid === 1
            ? "<h3>Bitbucket</h3><hr><h2>Сбой сборки в ветке production</h2><p>Не удалось завершить сборку <b>gitstream</b>. На этапе Build не хватило памяти.</p><p>" +
              row.preview +
              "</p><hr><p>✓ Установка зависимостей</p><p>✓ Тесты</p><p>✕ Build</p>"
            : null,
        to: "",
        files: [],
      };
    case "seen":
      rows
        .filter((m) => req.uids?.includes(m.uid))
        .forEach((m) => {
          m.seen = req.value;
        });
      break;
    case "star":
      if (row) row.starred = req.value;
      break;
    case "move":
      if (row) row.folder = req.destination;
      break;
    case "remove":
      mailboxes.delete(id);
      break;
  }
  return null;
}
