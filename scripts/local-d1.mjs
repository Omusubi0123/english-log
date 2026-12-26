// In-memory stand-in for the D1 API, backed by Node's built-in SQLite so that tests and
// the local demo execute the real SQL. Never part of the production bundle.
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

class LocalStatement {
  constructor(database, sql, params = []) {
    this.database = database;
    this.sql = sql;
    this.params = params;
  }

  bind(...params) {
    return new LocalStatement(this.database, this.sql, params);
  }

  execute() {
    return { success: true, meta: {}, results: this.database.prepare(this.sql).all(...this.params) };
  }

  async all() {
    return this.execute();
  }

  async run() {
    return this.execute();
  }

  async first() {
    return this.execute().results[0] ?? null;
  }
}

export class LocalD1 {
  constructor() {
    this.database = new DatabaseSync(':memory:');
  }

  prepare(sql) {
    return new LocalStatement(this.database, sql);
  }

  async batch(statements) {
    this.database.exec('BEGIN');
    try {
      const results = statements.map((statement) => statement.execute());
      this.database.exec('COMMIT');
      return results;
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
  }

  async applyMigrations(folder) {
    const names = (await readdir(folder)).filter((name) => name.endsWith('.sql')).sort();
    for (const name of names) {
      const sql = await readFile(path.join(folder, name), 'utf8');
      for (const statement of sql.split('--> statement-breakpoint')) this.database.exec(statement);
    }
    return this;
  }
}
