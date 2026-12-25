#!/usr/bin/env node
// Applies pending SQL migrations from db/migrations to the SQLite database.
import { DB_PATH, migrate, openDb } from "./db-lib.mjs";

const db = openDb();
const applied = migrate(db);
db.close();
console.log(`Database: ${DB_PATH}`);
console.log(applied.length ? `Applied migrations: ${applied.join(", ")}` : "No pending migrations.");
