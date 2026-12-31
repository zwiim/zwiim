// The patterns WebKit reads wrong, as it is given them. Node reads both right, so what is checked is how they are written.
import { expect, it } from "vitest";
import { forWebKit } from "@/lib/line-start";

it.each([
  ["a comment after code", String.raw`(^[\t ]+)?((//)(?:\s*((@)internal)(?=\s|$))?)`, String.raw`((?<=^)[\t ]+)?((//)(?:\s*((@)internal)(?=\s|$))?)`],
  ["a group left out with the one around it", "(?:a(^b))*c", "(?:a((?<=^)b))*c"],
  ["one that may be left out by its count", "(^a){0,1}b", "((?<=^)a){0,1}b"],
])("writes the start of a line another way in %s", (_, pattern, written) => {
  expect(forWebKit(pattern)).toBe(written);
});

it.each([
  ["at the start of all of it", "^(a)?b"],
  ["in a group that is always there", "(^a|b)c?"],
  ["that is a letter", String.raw`(\^a)?b`],
  ["that turns a set around", "([^a])?b"],
  ["in a set", "([a^(])?b"],
])("leaves one %s", (_, pattern) => {
  expect(forWebKit(pattern)).toBe(pattern);
});

it("finds the same", () => {
  const [was, now] = ["(^a)?b", forWebKit("(^a)?b")].map((p) => new RegExp(p));
  for (const text of ["ab", "xb", "xab", "b", "a"]) expect(now!.exec(text)).toEqual(was!.exec(text));
});
