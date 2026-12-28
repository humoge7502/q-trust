import { afterEach, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { subprocessEnv } from "../src/services/subprocess-env.js";

// Composed at runtime so secret scanners never see credential-shaped literals.
const FAKE_DEPLOYER = ["qt82", "fake", "deployer", "value", "7c1d"].join("-");
const FAKE_DB = ["postgres", "qt82", "fake", "db"].join("://");
const FAKE_API_KEY = ["qt82", "fake", "api", "key", "4b2e"].join("-");

const SECRET_KEYS = [
  "QTRUST_DEPLOYER_PRIVATE_KEY",
  "DATABASE_URL",
  "QTRUST_API_KEYS",
  "QTRUST_TENANT_KEY_PEPPER",
] as const;
const original = new Map<string, string | undefined>(
  SECRET_KEYS.map((key) => [key, process.env[key]]),
);
const originalInspectorPath = process.env.QTRUST_INSPECTOR_PATH;
const originalSideModel = process.env.QTRUST_SIDE_CHANNEL_MODEL;

afterEach(() => {
  for (const key of SECRET_KEYS) {
    const value = original.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  if (originalInspectorPath === undefined) delete process.env.QTRUST_INSPECTOR_PATH;
  else process.env.QTRUST_INSPECTOR_PATH = originalInspectorPath;
  if (originalSideModel === undefined) delete process.env.QTRUST_SIDE_CHANNEL_MODEL;
  else process.env.QTRUST_SIDE_CHANNEL_MODEL = originalSideModel;
});

describe("QT-82 subprocess environment", () => {
  it("keeps secret and unrelated env vars out while forwarding only explicit safe keys", () => {
    process.env.QTRUST_DEPLOYER_PRIVATE_KEY = FAKE_DEPLOYER;
    process.env.DATABASE_URL = FAKE_DB;
    process.env.QTRUST_API_KEYS = FAKE_API_KEY;
    process.env.QTRUST_TENANT_KEY_PEPPER = FAKE_DEPLOYER;
    process.env.QTRUST_INSPECTOR_PATH = "/opt/qtrust/inspector";
    process.env.QTRUST_SIDE_CHANNEL_MODEL = "/models/side_channel.pt";

    const env = subprocessEnv({
      forward: [
        "QTRUST_INSPECTOR_PATH",
        "QTRUST_SIDE_CHANNEL_MODEL",
        // A caller mistake must not leak a secret-bearing name.
        "QTRUST_DEPLOYER_PRIVATE_KEY",
      ],
    });

    expect(env.QTRUST_INSPECTOR_PATH).toBe("/opt/qtrust/inspector");
    expect(env.QTRUST_SIDE_CHANNEL_MODEL).toBe("/models/side_channel.pt");
    expect(env.QTRUST_DEPLOYER_PRIVATE_KEY).toBeUndefined();
    expect(env.DATABASE_URL).toBeUndefined();
    expect(env.QTRUST_API_KEYS).toBeUndefined();
    expect(env.QTRUST_TENANT_KEY_PEPPER).toBeUndefined();
    expect(env.PYTHONIOENCODING).toBe("utf-8");
    expect(env.PYTHONUTF8).toBe("1");
    // Not base-allowed and not forwarded.
    expect(env.NODE_OPTIONS).toBeUndefined();
  });

  it("a real spawned child receives the allowlisted environment, not backend secrets", async () => {
    process.env.QTRUST_DEPLOYER_PRIVATE_KEY = FAKE_DEPLOYER;
    process.env.DATABASE_URL = FAKE_DB;
    process.env.QTRUST_API_KEYS = FAKE_API_KEY;
    process.env.QTRUST_TENANT_KEY_PEPPER = FAKE_DEPLOYER;
    process.env.QTRUST_INSPECTOR_PATH = "/opt/qtrust/inspector";
    process.env.NODE_OPTIONS = "--no-warnings"; // not on the base allowlist

    const childEnv = subprocessEnv({ forward: ["QTRUST_INSPECTOR_PATH"] });
    const stdout = await new Promise<string>((resolve, reject) => {
      const child = spawn(process.execPath, ["-e", "process.stdout.write(JSON.stringify(process.env))"], {
        env: childEnv,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "";
      let err = "";
      child.stdout.on("data", (chunk: Buffer) => {
        out += chunk;
      });
      child.stderr.on("data", (chunk: Buffer) => {
        err += chunk;
      });
      child.on("error", reject);
      child.on("close", (code) => {
        if (code === 0) resolve(out);
        else reject(new Error(`child exited ${code}: ${err}`));
      });
    });

    const seen = JSON.parse(stdout) as Record<string, string>;
    expect(seen.QTRUST_INSPECTOR_PATH).toBe("/opt/qtrust/inspector");
    expect(seen.PYTHONIOENCODING).toBe("utf-8");
    expect(seen.QTRUST_DEPLOYER_PRIVATE_KEY).toBeUndefined();
    expect(seen.DATABASE_URL).toBeUndefined();
    expect(seen.QTRUST_API_KEYS).toBeUndefined();
    expect(seen.QTRUST_TENANT_KEY_PEPPER).toBeUndefined();
    expect(seen.NODE_OPTIONS).toBeUndefined();
  });
});
