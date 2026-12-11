import { describe, expect, it } from "vitest";
import { parseConflict, resolvedConflict, type ConflictBlock } from "./conflictBlocks";

describe("conflict blocks", () => {
  it("preserves surrounding lines and resolves each block independently", () => {
    const sections = parseConflict(
      "leading\n<<<<<<< HEAD\ncurrent\n=======\nincoming\n>>>>>>> other\n"
      + "between\n<<<<<<< HEAD\nleft\n=======\nright\n>>>>>>> other\ntrailing",
    );
    expect(resolvedConflict(sections)).toBeNull();
    const [first, second] = sections.filter((section): section is ConflictBlock => typeof section !== "string");
    first.result = first.theirs;
    second.result = second.ours + second.theirs;
    expect(resolvedConflict(sections)).toBe("leading\nincoming\nbetween\nleft\nright\ntrailing");
  });

  it("recognizes diff3 base, custom-length markers, and CRLF", () => {
    const sections = parseConflict(
      "<<<<<<<<< Updated upstream\r\none\r\n||||||||| base\r\nzero\r\n"
      + "=========\r\ntwo\r\n>>>>>>>>> Stashed changes\r\n",
    );
    expect(sections).toEqual([{ ours: "one\r\n", base: "zero\r\n", theirs: "two\r\n", result: null }]);
  });

  it("preserves an editable file with incomplete markers", () => {
    const text = "unfinished\n<<<<<<< HEAD\none\n";
    expect(parseConflict(text)).toEqual([text]);
  });
});
