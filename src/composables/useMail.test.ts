import { beforeEach, describe, expect, it, vi } from "vitest";
import { useMail } from "./useMail";

vi.mock("./useProgress", () => ({ invoke: vi.fn() }));

describe("выбор почты в списке источников", () => {
  const mail = useMail();

  beforeEach(() => {
    mail.openAccount("work");
    mail.openFolder("sent");
    mail.query.value = "release";
    mail.toggleSmart("starred");
    mail.selectedKey.value = "letter";
    mail.mailActive.value = false;
  });

  it("возвращает из Git к прежней переписке и фильтрам того же ящика", () => {
    mail.selectMailSource("work");
    expect(mail.mailActive.value).toBe(true);
    expect(mail.folder.value).toBe("sent");
    expect(mail.selectedKey.value).toBe("letter");
    expect(mail.query.value).toBe("release");
    expect(mail.smart.value.has("starred")).toBe(true);
  });

  it("при смене ящика открывает его входящие без отборов другой учётки", () => {
    mail.selectMailSource("home");
    expect(mail.mailActive.value).toBe(true);
    expect([...mail.accountFilter.value!]).toEqual(["home"]);
    expect(mail.folder.value).toBe("inbox");
    expect(mail.hasFilters.value).toBe(true);
    expect(mail.smart.value.size).toBe(0);
    expect(mail.query.value).toBe("");
    expect(mail.selectedKey.value).toBeNull();
  });

  it("переключатель ящика открывает общие входящие даже без подключённых ящиков", () => {
    mail.selectMailSource(null);
    expect(mail.mailActive.value).toBe(true);
    expect(mail.accountFilter.value).toBeNull();
    expect(mail.folder.value).toBe("inbox");
    expect(mail.hasFilters.value).toBe(false);
  });

  it("при переходе из общей ленты к ящику прекращает показывать остальные", () => {
    mail.openAccount(null);
    mail.selectMailSource("work");
    expect([...mail.accountFilter.value!]).toEqual(["work"]);
    mail.selectMailSource(null);
    expect(mail.accountFilter.value).toBeNull();
  });
});
