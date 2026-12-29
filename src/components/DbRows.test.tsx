import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { TableInfo } from "../hooks/useDatabases";
import DbRows from "./DbRows";
import { ConfirmHost } from "./Overlay";

const base = { nullable: true, default: null, primary: false, generated: false, references: null, comment: "" };
const info: TableInfo = {
  columns: [
    { ...base, name: "id", kind: "bigint", primary: true, nullable: false, default: "auto_increment" },
    { ...base, name: "name", kind: "varchar(20)" },
    { ...base, name: "age", kind: "int" },
  ],
  indexes: [], ddl: "", select: "SELECT * FROM `t`",
};
const page = (n: number, offset: number) => ({
  type: "rows", limit: 101, ms: 1,
  grid: { columns: ["id", "name", "age"].map((name) => ({ name, numeric: name !== "name" })), rows: Array.from({ length: n }, (_, i) => [String(offset + i + 1), "n" + (offset + i + 1), null]), truncated: false },
});

function setup(props: Partial<Parameters<typeof DbRows>[0]> = {}, count: number | null = 1, rows = 3) {
  const call = vi.fn(async (command: string, args?: Record<string, unknown>): Promise<unknown> => {
    const sql = String(args?.sql);
    if (command === "db_write") return { affected: count ?? 1, ms: 2 };
    if (sql.startsWith("SELECT")) {
      const offset = Number(sql.match(/OFFSET (\d+)/)?.[1] ?? 0);
      return page(Math.max(0, rows - offset), offset);
    }
    return { type: "confirm", verb: sql.split(" ")[0], sql, count, wholeTable: false, reversible: true };
  });
  render(<DbRows engine="mysql" info={info} view={false} name="t" label="shop" production={false} writable call={call as never} {...props} />);
  render(<ConfirmHost />);
  const sent = (command: string) => call.mock.calls.filter((c) => c[0] === command).map((c) => c[1]!);
  return { call, sent };
}
const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;

it("双击一行编辑，只更新改过的列；没改动不能保存", async () => {
  const { sent } = setup();
  fireEvent.doubleClick(await screen.findByText("n2"));
  const dialog = within(screen.getByRole("dialog", { name: "Edit row" }));
  expect((dialog.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(dialog.getByRole("textbox", { name: "name" }), { target: { value: "" } });
  fireEvent.change(dialog.getByRole("textbox", { name: "age" }), { target: { value: "8" } });
  fireEvent.click(dialog.getByRole("button", { name: "Save" }));
  await screen.findByText("1 rows changed · 2 ms");
  expect(sent("db_write")).toEqual([{ sql: "UPDATE `t`\nSET `name` = '', `age` = 8\nWHERE `id` = 2", expected: 1, name: "" }]);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("新增：没填的列交给默认值；关掉填了一半的窗口先问", async () => {
  const { sent } = setup({}, null);
  await screen.findByText("n1");
  fireEvent.click(button("New row"));
  const dialog = within(screen.getByRole("dialog", { name: "New row" }));
  expect((dialog.getByRole("textbox", { name: "id" }) as HTMLInputElement).placeholder).toBe("Automatic");
  fireEvent.change(dialog.getByRole("textbox", { name: "name" }), { target: { value: "新" } });
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  fireEvent.click(dialog.getByRole("button", { name: "age NULL" }));
  fireEvent.click(dialog.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(sent("db_write")).toHaveLength(1));
  expect(sent("db_write")[0]).toEqual({ sql: "INSERT INTO `t` (`name`, `age`)\nVALUES ('新', NULL)", expected: null, name: "" });
});

it("删除要确认；行数和选中的对不上就不写", async () => {
  const ok = setup({}, 2);
  await screen.findByText("n1");
  expect(button("Delete").disabled).toBe(true);
  fireEvent.click(screen.getByLabelText("Select row 1"));
  fireEvent.click(screen.getByLabelText("Select row 3"));
  fireEvent.click(button("Delete 2"));
  const dialog = within(await screen.findByRole("alertdialog", { name: "Delete 2 rows on shop?" }));
  expect(ok.sent("db_write")).toHaveLength(0);
  fireEvent.click(dialog.getByRole("button", { name: "Delete 2 rows" }));
  await waitFor(() => expect(ok.sent("db_write")).toHaveLength(1));
  expect(ok.sent("db_write")[0]).toMatchObject({ expected: 2, sql: "DELETE FROM `t`\nWHERE (`id` = 1)\n   OR (`id` = 3)" });
  // 又选了一行，但它已经不在了
  await waitFor(() => expect(button("Delete").disabled).toBe(true));
  await waitFor(() => expect((screen.getByLabelText("Select row 1") as HTMLInputElement).checked).toBe(false));
  fireEvent.click(screen.getByLabelText("Select row 1"));
  fireEvent.click(button("Delete 1"));
  await screen.findByText(/changed or were deleted/);
  expect(ok.sent("db_write")).toHaveLength(1);
});

it("生产库里编辑也要输入连接名", async () => {
  const { sent } = setup({ production: true });
  fireEvent.doubleClick(await screen.findByText("n1"));
  fireEvent.change(screen.getByRole("textbox", { name: "name" }), { target: { value: "x" } });
  fireEvent.click(button("Save"));
  fireEvent.change(await screen.findByLabelText(/Type the connection name/), { target: { value: "shop" } });
  expect(sent("db_write")).toHaveLength(0);
  fireEvent.click(button("Update 1 rows"));
  await waitFor(() => expect(sent("db_write")[0]).toMatchObject({ name: "shop", expected: 1 }));
});

it("只读、没有主键、视图时收起对应的操作", async () => {
  const { sent } = setup({ writable: false });
  await screen.findByText("n1");
  expect(button("New row").disabled).toBe(true);
  fireEvent.doubleClick(screen.getByText("n1"));
  // 只读时双击仍是看单元格全文
  expect(screen.getByRole("dialog", { name: "name" })).toBeTruthy();
  expect(sent("db_write")).toHaveLength(0);
});
it("没有主键只能新增", async () => {
  setup({ info: { ...info, columns: info.columns.map((c) => ({ ...c, primary: false })) } });
  await screen.findByText(/no primary key/);
  expect(button("New row")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
});

it("翻页和筛选", async () => {
  const onCount = vi.fn();
  const { sent } = setup({ onCount }, 1, 101);
  await screen.findByText("n100");
  expect(screen.queryByText("n101")).toBeNull();
  expect(onCount).not.toHaveBeenCalled();
  fireEvent.click(button("Next"));
  await waitFor(() => expect(sent("db_run").pop()!.sql).toContain("OFFSET 100"));
  await screen.findByText("Page 2");
  expect(await screen.findByText("n101")).toBeTruthy();
  expect(button("Next").disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("Value to find"), { target: { value: "ab" } });
  fireEvent.click(button("Filter"));
  await waitFor(() => expect(sent("db_run").pop()!.sql).toMatch(/LIKE '%ab%'[\s\S]*OFFSET 0/));
});

it("看到最后一页才报总行数，筛选后的行数不算", async () => {
  const onCount = vi.fn();
  const { sent } = setup({ onCount });
  await waitFor(() => expect(onCount.mock.calls).toEqual([[3]]));
  fireEvent.change(screen.getByLabelText("Value to find"), { target: { value: "ab" } });
  fireEvent.click(button("Filter"));
  await waitFor(() => expect(sent("db_run")).toHaveLength(2));
  await waitFor(() => expect(button("New row").disabled).toBe(false));
  expect(onCount).toHaveBeenCalledTimes(1);
});
