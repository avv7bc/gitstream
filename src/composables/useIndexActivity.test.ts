import { afterEach, expect, it, vi } from "vitest";
import { ref } from "vue";
import { useIndexActivity } from "./useIndexActivity";

const repoPath = ref<string | null>(null);
vi.mock("./useRepo", () => ({ useRepo: () => ({ repoPath }) }));

afterEach(() => {
  repoPath.value = null;
});

it("serializes index operations per repository and releases the lock after a failure", async () => {
  const { indexBusy, anyIndexBusy, runIndexOperation } = useIndexActivity();
  repoPath.value = "/one";
  let fail!: (error: Error) => void;
  const running = runIndexOperation("/one", () => new Promise<never>((_, reject) => {
    fail = reject;
  }));
  expect(indexBusy.value).toBe(true);
  await expect(runIndexOperation("/one", async () => "overlap")).rejects.toThrow("already in progress");

  repoPath.value = "/two";
  expect(indexBusy.value).toBe(false);
  expect(anyIndexBusy.value).toBe(true);
  await expect(runIndexOperation("/two", async () => "independent")).resolves.toBe("independent");

  const rejected = expect(running).rejects.toThrow("hook rejected");
  fail(new Error("hook rejected"));
  await rejected;
  repoPath.value = "/one";
  expect(indexBusy.value).toBe(false);
  expect(anyIndexBusy.value).toBe(false);
  await expect(runIndexOperation("/one", async () => "retry")).resolves.toBe("retry");
});
