import { expect, it, vi } from "vitest";
import { commitCache } from "./commitCache";
vi.mock("@/composables/useProgress", () => ({ invoke: vi.fn() }));

it("shares reads, separates paths and repos, evicts old objects and retries errors", async () => {
  const read = commitCache(2, 1024);
  const load = vi.fn(async () => "ok");
  const oid = "a".repeat(40);
  const get = (repo: string, file: string) => read(repo, oid, file, load);
  await Promise.all([get("a", "foo"), get("a", "foo")]);
  await get("a", "bar");
  await get("a", "foo");
  await get("b", "foo");
  await get("a", "bar");
  expect(load).toHaveBeenCalledTimes(4);
  await expect(read("a", oid, "fail", async () => { throw Error("failed"); })).rejects.toThrow();
  expect(await get("a", "fail")).toBe("ok");
  await read("a", oid, "large", async () => "x".repeat(2000));
  expect(await get("a", "large")).toBe("ok");
});
