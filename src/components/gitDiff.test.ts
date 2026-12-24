import { describe, expect, it } from "vitest";
import { parseDiff } from "./gitDiff";

describe("parseDiff", () => {
  it("给增删和上下文行标上各自的行号，去掉文件头", () => {
    const rows = parseDiff(
      "diff --git a/x b/x\nindex 1..2 100644\n--- a/x\n+++ b/x\n@@ -3,3 +3,4 @@ fn\n a\n-b\n+c\n+d\n e\n",
    );
    expect(rows.map((r) => [r.kind, r.oldNo, r.newNo, r.text])).toEqual([
      ["hunk", undefined, undefined, "@@ -3,3 +3,4 @@ fn"],
      ["ctx", 3, 3, "a"],
      ["del", 4, undefined, "b"],
      ["add", undefined, 4, "c"],
      ["add", undefined, 5, "d"],
      ["ctx", 5, 6, "e"],
    ]);
  });

  it("块里以 -- 开头的内容不会被当成文件头", () => {
    const rows = parseDiff("--- a/q.sql\n+++ b/q.sql\n@@ -1 +1 @@\n--- old\n+++ new\n");
    expect(rows.slice(1).map((r) => [r.kind, r.text])).toEqual([
      ["del", "-- old"],
      ["add", "++ new"],
    ]);
  });

  it("未跟踪的新文件整份是新增，从第 1 行数起", () => {
    const rows = parseDiff("@@ 新文件 @@\n+a\n+\n");
    expect(rows.slice(1)).toEqual([
      { kind: "add", newNo: 1, text: "a" },
      { kind: "add", newNo: 2, text: "" },
    ]);
  });

  it("二进制之类的说明原样保留，空 diff 没有行", () => {
    expect(parseDiff("(二进制文件)")).toEqual([{ kind: "meta", text: "(二进制文件)" }]);
    expect(parseDiff("")).toEqual([]);
  });
});
