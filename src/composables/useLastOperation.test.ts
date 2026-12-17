import { describe, it, expect, vi } from "vitest";

// Модуль при импорте подписывается на события Tauri — в тестах это заглушки.
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { parseGitSubcommand } from "./useLastOperation";

describe("parseGitSubcommand", () => {
  it("берёт подкоманду после git", () => {
    expect(parseGitSubcommand("$ git commit -F -")).toBe("commit");
    expect(parseGitSubcommand("git push origin main")).toBe("push");
  });

  it("пропускает глобальные опции git, в том числе со значением", () => {
    expect(parseGitSubcommand("$ git -c core.quotePath=false checkout main")).toBe("checkout");
    expect(parseGitSubcommand("$ git -C /repo --no-pager cherry-pick abc")).toBe("cherry-pick");
  });

  it("не считает служебные записи операциями git", () => {
    expect(parseGitSubcommand("$ git (update) pkexec apt-get install ./x.deb")).toBeNull();
    expect(parseGitSubcommand("pkexec apt-get install")).toBeNull();
    expect(parseGitSubcommand("$ git")).toBeNull();
    expect(parseGitSubcommand("")).toBeNull();
  });
});
