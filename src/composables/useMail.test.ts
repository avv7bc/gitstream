import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MailNode, Page } from "./useMail";
import { referencedCommit } from "@/utils/mail";

const { invoke, toast } = vi.hoisted(() => ({ invoke: vi.fn(), toast: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("./useToast", () => ({ showToast: toast }));

const node: MailNode = { id: "work", name: "Work", address: "work@example.org", type: "email" };
function page(validity = 5): Page {
  return {
    folders: [],
    validity,
    total: 2,
    more: false,
    unread: 2,
    next: 91,
    messages: [90, 89].map((uid) => ({
      uid,
      sender: "Alice",
      subject: "Message " + uid,
      email: "alice@example.org",
      preview: "Здравствуйте",
      seen: false,
      starred: false,
      date: null,
    })),
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((fn) => {
    resolve = fn;
  });
  return { resolve, promise };
}
beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("localStorage", { getItem: () => null });
  invoke.mockReset().mockImplementation(async (_cmd, { request }) => {
    if (request.type === "sync") return page();
    if (request.type === "body") return { text: String(request.message.uid) };
    return null;
  });
});
afterEach(() => vi.unstubAllGlobals());

async function boot() {
  const api = await import("./useMail");
  api.registerAccount(node);
  await vi.waitFor(() => expect(api.accounts.get(node.id)?.loading).toBe(false));
  const state = api.accounts.get(node.id)!;
  return { api, state };
}

describe("mail", () => {
  it("keeps the selection and search per account without marking a preview as read", async () => {
    const { api, state } = await boot();
    api.selectAccount("work");
    api.searchPage(state, "89");
    await api.openMessage(state, api.visibleMessages(state)[0], false);
    expect(state.unread).toBe(2);
    await api.openMessage(state, api.currentHeader(state)!);
    expect(state.unread).toBe(1);
    api.registerAccount({ ...node, id: "other" });
    api.selectAccount("other");
    expect(api.mailbox.value?.query).toBe("");
    api.selectAccount("work");
    expect(api.mailbox.value?.uid).toBe(89);
    expect(api.mailbox.value?.query).toBe("89");
  });

  it("ignores a late body after folder change even if the UID is reused", async () => {
    const { api, state } = await boot();
    const first = deferred<{ text: string }>();
    invoke.mockReturnValueOnce(first.promise);
    const read = api.openMessage(state, state.data!.messages[1]);
    api.goFolder(state, "Archive");
    first.resolve({ text: "old folder" });
    await read;
    expect(state.content).toBeNull();
    expect(state.uid).toBeNull();
    expect(invoke.mock.calls.some(([, arg]) => arg.request.type === "seen")).toBe(false);
  });

  it("keeps cached mail accessible when network sync fails", async () => {
    const { api, state } = await boot();
    invoke.mockResolvedValueOnce(page(99)).mockRejectedValueOnce("network");
    api.goFolder(state, "Archive");
    await vi.waitFor(() => expect(state.error).not.toBe(""));
    expect(state.data?.validity).toBe(99);
    expect(api.visibleMessages(state)).toHaveLength(2);
  });

  it("does not falsely report success on a rejected move", async () => {
    const { api, state } = await boot();
    api.selectAccount("work");
    invoke.mockRejectedValueOnce("move");
    await api.moveMessage(state, "Trash");
    expect(state.data?.messages).toHaveLength(2);
    expect(state.uid).toBe(90);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ kind: "error" }));
  });

  it("keeps a just-read message open when the unread filter removes its row", async () => {
    const { api, state } = await boot();
    state.filter = "unseen";
    api.selectAccount("work");
    await api.openMessage(state, state.data!.messages[1]);
    expect(api.visibleMessages(state)).toHaveLength(1);
    expect(api.currentHeader(state)?.seen).toBe(true);
    expect(state.content?.text).toBe("89");
  });

  it("only recognizes unambiguous SHA prefixes from local history", () => {
    const commits = [{ oid: "abcd1234".padEnd(40, "0") }, { oid: "abcd1235".padEnd(40, "1") }];
    expect(referencedCommit("Build ABCD1234", commits)).toBe(commits[0].oid);
    expect(referencedCommit("Build abcd123", commits)).toBeNull();
    expect(referencedCommit("Not a commit 0000000", commits)).toBeNull();
  });
});

it("sends a folder search only when submitted and keeps the query while paging", async () => {
  const { api, state } = await boot();
  invoke.mockClear();
  api.searchPage(state, "кириллица");
  expect(invoke).not.toHaveBeenCalled();
  api.goFolder(state, "INBOX", "all", 0, state.query);
  await vi.waitFor(() => expect(state.loading).toBe(false));
  expect(invoke).toHaveBeenLastCalledWith("mail_request", {
    id: "work",
    request: {
      type: "sync",
      folder: "INBOX",
      filter: "all",
      page: 0,
      search: "кириллица",
    },
  });
  expect(api.visibleMessages(state)).toHaveLength(2);
  api.goFolder(state, state.folder, state.filter, 1, state.search);
  expect(invoke).toHaveBeenLastCalledWith("mail_request", {
    id: "work",
    request: {
      type: "sync",
      folder: "INBOX",
      filter: "all",
      page: 1,
      search: "кириллица",
    },
  });
});

it("resolves links only against unambiguous registered repository paths", async () => {
  const { commitLink } = await import("@/utils/mail");
  const repos = [{ path: "/dev/mono", name: "Backend" }];
  const url = "https://bitbucket.org/work/mono/commits/e3053546";
  expect(commitLink(url, repos, null, [])).toEqual({ ...repos[0], oid: "e3053546" });
  expect(commitLink(url, [...repos, { path: "/tmp/mono", name: "Other" }], null, [])).toBeNull();
  expect(commitLink("https://example.org/dev/unknown/commit/abcde123", repos, null, [])).toBeNull();
});
