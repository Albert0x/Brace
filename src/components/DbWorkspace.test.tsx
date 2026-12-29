import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import DbWorkspace from "./DbWorkspace";
import { ConfirmHost } from "./Overlay";
import { emptyConnection, type DbConnection } from "../hooks/useDatabases";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const mocked = vi.mocked(invoke);

type Handler = (args: Record<string, unknown>) => unknown;
let handlers: Record<string, Handler>;
const calls = (command: string) => mocked.mock.calls.filter((c) => c[0] === command).map((c) => c[1] as Record<string, unknown>);

beforeEach(() => {
  // 上一个用例卸载时的断开调用发生在 afterEach 里，所以在开始前清
  vi.clearAllMocks();
  handlers = {
    db_open: () => ({ version: "PostgreSQL 16", schema: "public", timeZone: "UTC", writable: false }),
    db_objects: () => ({ schemas: ["audit", "empty", "public"], objects: [
      { schema: "public", name: "orders", view: false, rows: 41872 },
      { schema: "public", name: "paid", view: true, rows: null },
      { schema: "audit", name: "log", view: false, rows: null },
    ] }),
    db_run: () => ({ type: "rows", limit: 500, ms: 38, grid: { columns: [{ name: "id", numeric: true }], rows: [["1"], [null]], truncated: false } }),
    db_table: () => ({
      columns: [{ name: "id", kind: "bigint", nullable: false, default: null, primary: true, generated: false, references: null, comment: "编号" }],
      indexes: [], ddl: "CREATE TABLE orders ();", select: 'SELECT * FROM "public"."orders"',
    }),
  };
  mocked.mockImplementation(async (command, args) => {
    const h = handlers[command];
    if (command === "ai_destination" && !h) throw "OPENAI_API_KEY";
    return h?.(args as Record<string, unknown>);
  });
});


const setup = (extra: Partial<DbConnection> = {}, secret?: string) => {
  const props = {
    active: true, tabId: "tab", name: "shop", sidebar: document.body, queries: [], reopen: 0,
    connection: { ...emptyConnection(), id: "c", name: "shop", ...extra },
    takeSecret: vi.fn(() => secret), onSaveQueries: vi.fn(async () => {}), onInfo: vi.fn(), onConnections: vi.fn(), onAiSetup: vi.fn(),
  };
  return { props, ...render(<DbWorkspace {...props} />) };
};
const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;
const editor = () => screen.getByLabelText("SQL editor") as HTMLTextAreaElement;
const type = (sql: string) => {
  fireEvent.change(editor(), { target: { value: sql } });
  editor().setSelectionRange(sql.length, sql.length);
};
const connected = () => screen.findByRole("button", { name: /^orders/ });

describe("DbWorkspace", () => {
  it("输入密码连接，运行光标所在的语句，关标签时断开", async () => {
    const { unmount } = setup();
    expect(calls("db_open")).toHaveLength(0);
    const password = screen.getByLabelText(/Database password/) as HTMLInputElement;
    fireEvent.change(password, { target: { value: "pw" } });
    fireEvent.click(button("Connect"));
    await connected();
    expect(calls("db_open")[0]).toMatchObject({ connectionId: "c", password: "pw", sshId: null });
    type("select 0;\nselect 1");
    fireEvent.keyDown(editor(), { key: "Enter", ctrlKey: true });
    await screen.findByText("2 rows · 38 ms");
    expect(calls("db_run")[0].sql).toBe("select 1");
    expect(screen.getByText("NULL")).toBeTruthy();
    const id = calls("db_open")[0].id;
    unmount();
    expect(calls("db_close")).toEqual([{ id }]);
  });

  it("连接页带来的密码直接用，SQLite 不问密码", async () => {
    const first = setup({}, "from-page");
    await connected();
    expect(calls("db_open")[0].password).toBe("from-page");
    first.unmount();
    mocked.mockClear();
    setup({ engine: "sqlite", database: "D:\\a.db" });
    await connected();
    expect(screen.queryByLabelText(/Database password/)).toBeNull();
  });

  it("需要 SSH 时先核对指纹再登录；数据库密码输错不用重登 SSH", async () => {
    let ssh = false;
    let tries = 0;
    handlers.db_open = () => {
      if (!ssh) throw "sshNeeded";
      if (++tries === 1) throw "password authentication failed";
      return { version: "PostgreSQL 16", schema: "public", timeZone: "UTC", writable: false };
    };
    handlers.remote_probe = () => ({ host: "b.test", user: "dev", port: 22, keyPath: "", fingerprint: "SHA256:abc", trusted: false });
    handlers.remote_login = () => void (ssh = true);
    setup({ sshSession: "s1" });
    fireEvent.click(button("Connect"));
    await screen.findByText("SHA256:abc");
    expect(button("Connect").disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.change(screen.getByLabelText("SSH password"), { target: { value: "sshpw" } });
    fireEvent.click(button("Connect"));
    await screen.findByText("password authentication failed");
    expect(calls("remote_login")[0]).toMatchObject({ sessionId: "s1", secret: "sshpw" });
    expect(screen.queryByText("SHA256:abc")).toBeNull();
    fireEvent.click(button("Connect"));
    await connected();
    expect(calls("remote_login")).toHaveLength(1);
    expect(calls("db_open").pop()!.sshId).toBe(calls("remote_login")[0].id);
    expect(calls("remote_close")).toHaveLength(0);
  });

  it("生产库写入要输对连接名，带着预先统计的行数提交", async () => {
    handlers.db_run = () => ({ type: "confirm", verb: "UPDATE", sql: "UPDATE t SET a=1 WHERE b", count: 214, wholeTable: false, reversible: true });
    handlers.db_write = () => ({ affected: 214, ms: 9 });
    setup({ environment: "production" }, "pw");
    await connected();
    expect(screen.getByText("Production starts read-only")).toBeTruthy();
    fireEvent.click(button("Allow writes"));
    await screen.findByText("Writable");
    expect(calls("db_set_writable")[0].writable).toBe(true);
    type("UPDATE t SET a=1 WHERE b");
    fireEvent.click(button(/^Run/));
    await screen.findByRole("alertdialog", { name: "Update 214 rows on production?" });
    expect(button("Update 214 rows").disabled).toBe(true);
    const name = screen.getByLabelText(/Type the connection name/);
    fireEvent.change(name, { target: { value: "Shop" } });
    fireEvent.keyDown(name, { key: "Enter" });
    expect(calls("db_write")).toHaveLength(0);
    fireEvent.change(name, { target: { value: "shop" } });
    fireEvent.click(button("Update 214 rows"));
    await waitFor(() => expect(screen.getAllByText("214 rows changed · 9 ms").length).toBeGreaterThan(0));
    expect(calls("db_write")[0]).toMatchObject({ sql: "UPDATE t SET a=1 WHERE b", expected: 214, name: "shop" });
  });

  it.each([
    ["InnoDB", "mismatch:1:2", /nothing was committed/i],
    ["MyISAM", "notRolledBack:mismatch:1:2", /Check the data now.*Expected row count: 1.*Actual row count: 2/i],
  ] as const)("%s 行数不符时显示实际回滚结果", async (_, error, message) => {
    const sql = "UPDATE orders SET paid=1 WHERE paid=0";
    handlers.db_open = () => ({ version: "8.0.41", schema: "public", timeZone: "UTC", writable: true });
    handlers.db_run = () => ({ type: "confirm", verb: "UPDATE", sql, count: 1, wholeTable: false, reversible: true });
    handlers.db_write = () => { throw error; };
    setup({ engine: "mysql", database: "public" }, "pw");
    await connected();
    type(sql);
    fireEvent.click(button(/^Run/));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText(/tables that support transactions/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: /Update 1 row/ }));
    await screen.findByText(message);
    expect(calls("db_write")).toHaveLength(1);
  });

  it("看表结构，再把查询带回编辑器，原来写的不丢", async () => {
    setup({}, "pw");
    await connected();
    // 不是当前 schema 的先收着
    expect(screen.queryByRole("button", { name: /^log/ })).toBeNull();
    type("select 1");
    fireEvent.click(button(/^orders/));
    await screen.findByText("NULL");
    fireEvent.click(button("Structure"));
    await screen.findByText("编号");
    fireEvent.click(button("Query this table"));
    expect(editor().value).toBe('select 1;\n\nSELECT * FROM "public"."orders"\nLIMIT 100');
  });

  it("断线后保留 SQL，重连用新会话", async () => {
    setup({}, "pw");
    await connected();
    type("select 1");
    handlers.db_run = () => { throw "offline"; };
    fireEvent.click(button(/^Run/));
    await screen.findByRole("heading", { name: /shop disconnected/ });
    fireEvent.click(button("Reconnect"));
    await connected();
    expect(editor().value).toBe("select 1");
    const ids = calls("db_open").map((c) => c.id);
    expect(new Set(ids).size).toBe(2);
    // 目录重新可见时，旧会话的 useEffect 清理可能还没执行。
    await waitFor(() => expect(calls("db_close")).toEqual([{ id: ids[0] }]));
  });

  it("新建表的表单只把 SQL 放进编辑器；空的库也列出来", async () => {
    setup({}, "pw");
    await connected();
    expect(button(/^empty/)).toBeTruthy();
    fireEvent.click(button("New"));
    fireEvent.click(screen.getByRole("menuitem", { name: "New table" }));
    expect(button("Put in editor").disabled).toBe(true);
    expect((screen.getByLabelText("Schema") as HTMLSelectElement).value).toBe("public");
    fireEvent.change(screen.getByLabelText("Table name"), { target: { value: "items" } });
    // 误关后重新打开，填过的还在
    fireEvent.click(button("Cancel"));
    fireEvent.click(button("New"));
    fireEvent.click(screen.getByRole("menuitem", { name: "New table" }));
    fireEvent.click(button("Put in editor"));
    expect(editor().value).toContain('CREATE TABLE "public"."items" (');
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(calls("db_run")).toHaveLength(0);
  });

  it("表单里直接创建：只读先放行，出错留在表单里，成功后刷新列表", async () => {
    let exists = true;
    handlers.db_run = (a) => ({ type: "confirm", verb: "CREATE", sql: a.sql, count: null, wholeTable: false, reversible: true });
    handlers.db_write = () => { if (exists) throw "already exists"; return { affected: null, ms: 3 }; };
    setup({}, "pw");
    await connected();
    fireEvent.click(button("New"));
    fireEvent.click(screen.getByRole("menuitem", { name: "New table" }));
    fireEvent.change(screen.getByLabelText("Table name"), { target: { value: "items" } });
    const dialog = within(screen.getByRole("dialog"));
    const create = () => dialog.getByRole("button", { name: "Create" }) as HTMLButtonElement;
    expect(create().disabled).toBe(true);
    fireEvent.click(dialog.getByRole("button", { name: "Allow writes" }));
    await waitFor(() => expect(create().disabled).toBe(false));
    fireEvent.click(create());
    await dialog.findByText("already exists");
    exists = false;
    const before = calls("db_objects").length;
    fireEvent.click(create());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls("db_objects")).toHaveLength(before + 1);
    expect(calls("db_write").pop()!.sql).toContain('CREATE TABLE "public"."items"');
    expect(editor().value).toBe("");
  });

  it("生产库里从表单创建也要输入连接名", async () => {
    handlers.db_run = (a) => ({ type: "confirm", verb: "CREATE", sql: a.sql, count: null, wholeTable: false, reversible: true });
    handlers.db_open = () => ({ version: "PostgreSQL 16", schema: "public", timeZone: "UTC", writable: true });
    setup({ environment: "production" }, "pw");
    await connected();
    fireEvent.click(button("New"));
    fireEvent.click(screen.getByRole("menuitem", { name: "New database" }));
    fireEvent.change(screen.getByLabelText("Database name"), { target: { value: "x" } });
    fireEvent.click(button("Create"));
    await screen.findByLabelText(/Type the connection name/);
    expect(calls("db_write")).toHaveLength(0);
  });

  it("改了连接设置要提示；再点打开就用带来的密码重连，SQL 不丢", async () => {
    let secret: string | undefined = "old";
    const { props, rerender } = setup();
    const next = { ...props, takeSecret: vi.fn(() => { const s = secret; secret = undefined; return s; }) };
    rerender(<DbWorkspace {...next} reopen={1} />);
    await connected();
    type("select 1");
    // 设置没变又点了一次打开：不重连，密码丢掉
    secret = "unused";
    rerender(<DbWorkspace {...next} reopen={2} />);
    await waitFor(() => expect(secret).toBeUndefined());
    expect(calls("db_open")).toHaveLength(1);
    const edited = { ...next, connection: { ...props.connection, database: "brace_test" } };
    rerender(<DbWorkspace {...edited} reopen={2} />);
    expect(screen.getByText(/connection settings have changed/)).toBeTruthy();
    secret = "new";
    rerender(<DbWorkspace {...edited} reopen={3} />);
    await waitFor(() => expect(calls("db_open")).toHaveLength(2));
    await connected();
    expect(calls("db_open").map((c) => c.password)).toEqual(["old", "new"]);
    await waitFor(() => expect(calls("db_close")).toEqual([{ id: calls("db_open")[0].id }]));
    expect(screen.queryByText(/connection settings have changed/)).toBeNull();
    expect(editor().value).toBe("select 1");
  });

  it("MySQL 没指定库时，允许写入前先问一遍", async () => {
    handlers.db_open = () => ({ version: "MySQL 8", schema: "", timeZone: "SYSTEM", writable: false });
    setup({ engine: "mysql" }, "pw");
    render(<ConfirmHost />);
    await screen.findByRole("button", { name: /^audit/ });
    fireEvent.click(button("Allow writes"));
    await screen.findByRole("alertdialog", { name: "Allow writes to every database?" });
    fireEvent.click(button("Cancel"));
    expect(calls("db_set_writable")).toHaveLength(0);
    fireEvent.click(button("Allow writes"));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Allow writes" }));
    await screen.findByText("All databases");
    expect(calls("db_set_writable")).toHaveLength(1);
  });

  it("运行中可以停止；AI 草稿只进编辑器，不自动执行", async () => {
    handlers.ai_destination = () => ["https://ai.test/v1/chat/completions", "m"];
    handlers.db_draft_sql = () => ({ sql: "SELECT 2", explanation: "说明", partial: true });
    let finish = (_: unknown) => {};
    handlers.db_run = () => new Promise((r) => (finish = r));
    setup({}, "pw");
    await connected();
    const ask = await screen.findByLabelText("Describe the data you want");
    fireEvent.change(ask, { target: { value: "查一下" } });
    fireEvent.keyDown(ask, { key: "Enter" });
    await screen.findByText(/说明.*only some were sent/);
    expect(editor().value).toBe("SELECT 2");
    expect(calls("db_run")).toHaveLength(0);
    fireEvent.click(button(/^Run/));
    fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
    expect(calls("db_cancel")).toHaveLength(1);
    finish({ type: "rows", limit: 500, ms: 1, grid: { columns: [], rows: [], truncated: false } });
    await screen.findByText("0 rows · 1 ms");
  });
});
