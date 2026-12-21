import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import { dirname } from "node:path";

export function openDatabase(path, migrations = new URL("./migrations/", import.meta.url)) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const sql = new DatabaseSync(path); sql.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  sql.exec("CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, checksum TEXT NOT NULL)");
  for (const filename of readdirSync(migrations).filter(n => n.endsWith(".sql")).sort()) {
    const source = readFileSync(new URL(filename, migrations), "utf8"), checksum = createHash("sha256").update(source).digest("hex");
    const applied = sql.prepare("SELECT checksum FROM _migrations WHERE name = ?").get(filename);
    if (applied) { if (applied.checksum !== checksum) throw new Error(`Applied migration was modified: ${filename}`); continue; }
    sql.exec("BEGIN");
    try { sql.exec(source.replaceAll("--> statement-breakpoint", "")); sql.prepare("INSERT INTO _migrations (name, checksum) VALUES (?, ?)").run(filename, checksum); sql.exec("COMMIT"); }
    catch (error) { sql.exec("ROLLBACK"); throw error; }
  }
  class Query {
    constructor(text, values = []) { this.text = text; this.values = values; }
    bind(...values) { return new Query(this.text, values); }
    async first() { return sql.prepare(this.text).get(...this.values) ?? null; }
    async run() { return this.execute(); }
    execute() { const statement = sql.prepare(this.text); if (/^\s*SELECT/i.test(this.text)) return { results: statement.all(...this.values), meta: { changes: 0 } }; const result = statement.run(...this.values); return { results: [], meta: { changes: Number(result.changes) } }; }
  }
  return {
    sql, prepare: text => new Query(text),
    async batch(queries) {
      // The whole transaction executes synchronously; other requests cannot
      // interleave a second BEGIN on this SQLite connection.
      sql.exec("BEGIN"); try { const output = queries.map(q => q.execute()); sql.exec("COMMIT"); return output; } catch (error) { sql.exec("ROLLBACK"); throw error; }
    }, close: () => sql.close(),
  };
}
