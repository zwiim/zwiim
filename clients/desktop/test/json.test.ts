// JSON in the Editor: what is wrong with a file, and the file set out line by line.
import { describe, expect, it } from "vitest";
import { formatJson, isJson, jsonProblems } from "@/panels/editor/code/json";

const problems = (text: string, path = "a.json") => jsonProblems(text, path).map((p) => [text.slice(p.from, p.to), p.message]);

describe("which files are JSON", () => {
  it("goes by the name", () => {
    for (const path of ["a.json", "b/tsconfig.json", "x.jsonc", ".vscode/settings.json", ".babelrc", "web/.eslintrc"]) expect(isJson(path), path).toBe(true);
    for (const path of ["a.ts", "a.jsonl", "a.json5", ".prettierrc", ".eslintrc.js", ".eslintrc.yaml", "json"]) expect(isJson(path), path).toBe(false);
  });
});

describe("what is wrong with a JSON file", () => {
  it("is nothing for one that is right, or empty", () => {
    expect(problems('{"a": [1, true, null, "x"]}\n')).toEqual([]);
    expect(problems("")).toEqual([]);
    expect(problems(" \n")).toEqual([]);
  });

  it("is said where it is", () => {
    expect(problems('{"a" 1}')).toEqual([["1", "Colon expected"]]);
    expect(problems('{"a": 1 "b": 2}')).toEqual([['"b"', "Comma expected"]]);
    expect(problems('{"a": 1,}')).toEqual([["}", "Trailing comma"]]);
    expect(problems("[1, ]")).toEqual([["]", "Trailing comma"]]);
    expect(problems("{a: 1}")[0]).toEqual(["a", "Double quotes expected"]);
  });

  it("counts comments in, but for the files that are read with them", () => {
    const text = '{\n  // why\n  "a": 1,\n}';
    expect(problems(text)).toEqual([
      ["// why", "Comments are not allowed in JSON"],
      ["}", "Trailing comma"],
    ]);
    for (const path of ["a.jsonc", "tsconfig.json", "x/tsconfig.app.json", "tsconfig-base.json", "jsconfig.json", ".eslintrc.json", ".eslintrc.base.json", ".babelrc", ".vscode/launch.json", "p/.vscode/x.json"]) {
      expect(problems(text, path), path).toEqual([]);
    }
  });
});

describe("a JSON file set out", () => {
  const format = (text: string, indent = "  ") => formatJson(text, indent);

  it("has a line for each entry, in the indent it is given", () => {
    expect(format('{"a":1,"b":[1,{"c":null}]}')).toEqual({ text: '{\n  "a": 1,\n  "b": [\n    1,\n    {\n      "c": null\n    }\n  ]\n}' });
    expect(format('{"a":1}', "\t")).toEqual({ text: '{\n\t"a": 1\n}' });
  });

  it("keeps comments, a byte order mark, the last newline and the line endings", () => {
    expect(format('\uFEFF{"a":1, // why\r\n"b":2}\r\n')).toEqual({ text: '\uFEFF{\r\n  "a": 1, // why\r\n  "b": 2\r\n}\r\n' });
  });

  it("is the same text when there is nothing to do", () => {
    const text = '{\n  "a": 1\n}\n';
    expect(format(text)).toEqual({ text });
  });

  it("is refused where it cannot be read, with the line", () => {
    expect(format('{\n  "a": 1\n  "b": 2\n}')).toEqual({ line: 3, why: "Comma expected" });
  });

  it("is not refused for a comment or a trailing comma", () => {
    expect(format('{"a":1,}')).toHaveProperty("text");
  });
});
