import { cpSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const backendRoot = fileURLToPath(new URL("../", import.meta.url));
const source = path.join(backendRoot, "src", "db");
const target = path.join(backendRoot, "dist", "db");

mkdirSync(target, { recursive: true });
cpSync(path.join(source, "schema.sql"), path.join(target, "schema.sql"));
cpSync(path.join(source, "migrations"), path.join(target, "migrations"), { recursive: true });
