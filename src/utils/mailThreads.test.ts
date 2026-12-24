import { describe, expect, it } from "vitest";
import type { MailMessage } from "@/types/mail";
import { buildThreads, dateGroup, matchQuery, matchSmart, parsePeople, replyRecipients, splitQuote, subjectBase, validEmail } from "./mailThreads";

let uid = 0;
function msg(id: string, over: Partial<MailMessage> = {}): MailMessage {
  uid++;
  return {
    account: "a", folder: "INBOX", role: "inbox", uid, message_id: id, references: [], subject: "Тема", from: { name: "Марина", email: "m@x.io" },
    to: [{ name: "", email: "me@x.io" }], cc: [], date: uid * 100, unread: false, starred: false, snippet: "", attachments: false, automated: false, git: null, ...over,
  };
}
const inbox = (m: MailMessage) => m.role === "inbox";
const me = new Set(["me@x.io"]);

describe("buildThreads", () => {
  it("при раздельном показе отделяет ответы, сохраняя фильтр папки", () => {
    const list = [msg("a"), msg("b", { references: ["a"] }), msg("c", { references: ["a"], role: "sent" })];
    expect(buildThreads(list, inbox, false).map(t => t.messages.map(m => m.message_id))).toEqual([["b"], ["a"]]);
  });
  it("собирает переписку по ссылкам, а не по теме", () => {
    const t = buildThreads([msg("1"), msg("2", { references: ["1"] }), msg("3")], inbox);
    expect(t.map((x) => x.messages.map((m) => m.message_id))).toEqual([["3"], ["1", "2"]]);
  });
  it("склеивает ответы, даже если первого письма нет", () => {
    expect(buildThreads([msg("2", { references: ["1"] }), msg("3", { references: ["1"] })], inbox)).toHaveLength(1);
  });
  it("показывает свои ответы, но датирует переписку письмом из папки", () => {
    const first = msg("1");
    const mine = msg("2", { references: ["1"], role: "sent", folder: "Sent" });
    const [t] = buildThreads([first, mine], inbox);
    expect(t.messages).toHaveLength(2);
    expect(t.last).toBe(first);
    expect(t.scope).toEqual([first]);
  });
  it("не показывает письмо дважды, если оно есть в двух папках", () => {
    const inb = msg("1");
    const all = msg("1", { role: "archive", folder: "All" });
    expect(buildThreads([all, inb], inbox)[0].messages).toEqual([inb]);
  });
  it("прячет удалённые письма из живой переписки", () => {
    const del = msg("2", { references: ["1"], role: "trash", folder: "Trash" });
    const list = [msg("1"), del];
    expect(buildThreads(list, inbox)[0].messages).toHaveLength(1);
    expect(buildThreads(list, (m) => m.role === "trash")[0].messages).toHaveLength(2);
  });
  it("не смешивает учётки и письма без Message-ID", () => {
    expect(buildThreads([msg("1"), msg("1", { account: "b" }), msg(""), msg("")], inbox)).toHaveLength(4);
  });
  it("переживает письма, которые ссылаются друг на друга", () => {
    expect(buildThreads([msg("1", { references: ["2"] }), msg("2", { references: ["1"] })], inbox)).toHaveLength(1);
  });
  it("быстро собирает большой ящик", () => {
    const many = Array.from({ length: 20_000 }, (_, i) => msg(`x${i}`, { references: i % 5 ? [`x${i - 1}`] : [] }));
    const t0 = performance.now();
    expect(buildThreads(many, inbox)).toHaveLength(4000);
    expect(performance.now() - t0).toBeLessThan(1500);
  });
});

describe("поиск и фильтры", () => {
  const m = msg("q", { subject: "План релиза", unread: true, git: { slug: "acme/Shop", host: "", pr: 1, issue: null, sha: null, tag: null, url: null } });
  it("понимает слова и ключи", () => {
    for (const q of ["", "план", "from:марина", "is:unread релиза"]) expect(matchQuery(m, q), q).toBe(true);
    for (const q of ["отпуск", "from:пётр", "is:starred", "has:attachment", "is:oops", "repo:shop", "has:git"]) expect(matchQuery(m, q), q).toBe(false);
  });
  it("«ждут ответа» — последним писал человек, а не вы", () => {
    const one = (l: MailMessage[]) => matchSmart(buildThreads(l, inbox)[0], "answer", me);
    expect(one([msg("1")])).toBe(true);
    expect(one([msg("1", { automated: true })])).toBe(false);
    const mine = { references: ["1"], from: { name: "", email: "Me@x.io" } };
    expect(one([msg("1"), msg("2", { ...mine, role: "sent" })])).toBe(false);
    expect(one([msg("1"), msg("2", { ...mine, role: "drafts" })])).toBe(true);
  });
});

describe("мелочи", () => {
  it("тема без Re/Fwd", () => expect(subjectBase("Re: FWD: Отв: План")).toBe("План"));
  it("группы дат", () => {
    const now = new Date(2026, 11, 22, 0, 30);
    const at = (...a: [number, number, number, number]) => dateGroup(new Date(...a).getTime() / 1000, now);
    expect([at(2026, 11, 22, 0), at(2026, 11, 21, 23), at(2026, 11, 17, 9), at(2026, 11, 3, 9), at(2025, 11, 3, 9)]).toEqual(["today", "yesterday", "week", "month", "earlier"]);
  });
  it("цитата отделяется вместе со строкой «писал»", () => {
    expect(splitQuote("Да.\n\n22 дек, Иван писал:\n> Ок?\n> Точно?\n")).toEqual({ body: "Да.", quote: "22 дек, Иван писал:\n> Ок?\n> Точно?" });
    expect(splitQuote("> вопрос\nответ").quote).toBe("");
  });
  it("адреса", () => {
    expect(parsePeople('Марина <m@x.io>, "Иван П" <i@x.io>; a@b.ru')).toEqual([{ name: "Марина", email: "m@x.io" }, { name: "Иван П", email: "i@x.io" }, { name: "", email: "a@b.ru" }]);
    expect([validEmail("a@b.ru"), validEmail("a@b"), validEmail("a b@c.ru")]).toEqual([true, false, false]);
  });
  it("ответ всем не пишет самому себе и не повторяет адреса", () => {
    const m = msg("r", { to: [{ name: "", email: "ME@x.io" }, { name: "", email: "b@x.io" }], cc: [{ name: "", email: "B@x.io" }, { name: "", email: "c@x.io" }] });
    const r = replyRecipients(m, true, me);
    expect([r.to.map((p) => p.email), r.cc.map((p) => p.email)]).toEqual([["m@x.io"], ["b@x.io", "c@x.io"]]);
    expect(replyRecipients(msg("s", { from: { name: "", email: "me@x.io" }, to: [{ name: "", email: "z@x.io" }] }), false, me).to[0].email).toBe("z@x.io");
  });
});

it("matches text and attachment hits with header and local date conditions on one letter", () => {
  const m = msg("s", { date: new Date(2026, 8, 11, 12).getTime() / 1000 });
  const hits = new Set(["filename:check.pdf","билет"]);
  expect(matchQuery(m, "from:марина билет filename:check.pdf after:2026-09-11 before:2026-09-12", hits)).toBe(true);
  expect(matchQuery(m, "before:2026-09-11", hits)).toBe(false);
  expect(matchQuery(m, "after:2026-09-12", hits)).toBe(false);
});

it("distinguishes waiting for a response from messages I need to answer", () => {
  const sent = msg("s", { role: "sent", from: { name: "", email: "Me@x.io" }, date: 1 });
  const reply = msg("r", { references: ["s"], date: 2 });
  const waiting = (list: MailMessage[]) => matchSmart(buildThreads(list, () => true)[0], "waiting", me);
  expect(waiting([sent])).toBe(true);
  expect(waiting([sent, reply])).toBe(false);
  expect(waiting([sent, { ...reply, role: "drafts" }])).toBe(true);
});
