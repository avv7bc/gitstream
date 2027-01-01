import { expect, it } from "vitest";
import { columnDifferences, distinctRows, joins } from "./sqlRelations";
const a = { schema:"main", name:"parent", kind:"table" }, b = { ...a, name:"child" };

it("groups the columns of a composite relation while retaining each separate constraint", () => {
  const links = joins("sqlite", [
    ["1","main","child","a","main","parent","x"],
    ["1","main","child","b","main","parent","y"],
    ["2","main","child","d","main","parent","y"],
  ]);
  expect(links).toHaveLength(2);
  expect(links[0].sql).toContain('ON c."a" = p."x" AND c."b" = p."y"');
});

it("compares changed and absent columns, and compares data in the same column order", () => {
  const left = [["id","int"],["abc","text"]], right = [["id","int"],["abc","numeric"],["z","text"]];
  expect(columnDifferences(left,right).map(r=>r.name)).toEqual(["abc","z"]);
  expect(distinctRows("postgres",a,b,left,right)).toBe("");
  expect(distinctRows("postgres",a,b,left,left.slice().reverse())).toContain('EXCEPT SELECT "id", "abc" FROM "main"."child"');
});
