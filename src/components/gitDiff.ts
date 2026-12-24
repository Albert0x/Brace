// 把 git diff 的文本拆成带行号的行。和界面分开放，方便测试

export interface DiffRow {
  kind: "add" | "del" | "ctx" | "hunk" | "meta";
  oldNo?: number;
  newNo?: number;
  text: string;
}

// diff --git / index / --- / +++ 这几行面板标题里已经有了，不重复显示
const FILE_HEADER = /^(diff --git |index |--- |\+\+\+ )/;

export function parseDiff(diff: string): DiffRow[] {
  const lines = diff.replace(/\r?\n$/, "").split(/\r?\n/);
  const rows: DiffRow[] = [];
  let oldNo = 0;
  let newNo = 0;
  // 当前块还剩几行。只有块外的 --- / +++ 才是文件头：
  // 块里删掉一行 SQL 注释「-- x」，diff 里就是「--- x」，按前缀认会认错
  let oldLeft = 0;
  let newLeft = 0;

  for (const line of lines) {
    if (oldLeft > 0 || newLeft > 0) {
      const text = line.slice(1);
      if (line.startsWith("+")) {
        rows.push({ kind: "add", newNo: newNo++, text });
        newLeft--;
      } else if (line.startsWith("-")) {
        rows.push({ kind: "del", oldNo: oldNo++, text });
        oldLeft--;
      } else if (line.startsWith("\\")) {
        rows.push({ kind: "meta", text: line });
      } else {
        rows.push({ kind: "ctx", oldNo: oldNo++, newNo: newNo++, text });
        oldLeft--;
        newLeft--;
      }
      continue;
    }
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk) {
      oldNo = Number(hunk[1]);
      oldLeft = Number(hunk[2] ?? 1);
      newNo = Number(hunk[3]);
      newLeft = Number(hunk[4] ?? 1);
      rows.push({ kind: "hunk", text: line });
    } else if (line.startsWith("@@")) {
      // 未跟踪文件：后端自己拼的「@@ 新文件 @@」，后面整份都是新增
      oldLeft = 0;
      newNo = 1;
      newLeft = Infinity;
      rows.push({ kind: "hunk", text: line });
    } else if (!FILE_HEADER.test(line) && line.trim()) {
      rows.push({ kind: "meta", text: line });
    }
  }
  return rows;
}
