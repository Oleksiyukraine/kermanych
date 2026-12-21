import { afterEach, beforeEach, expect, test } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FsController } from "../src/http/fs.controller";

// The «@ Файл» picker's «Комп'ютер» scope (docs/specs/2026-12-21-external-folder-mentions.md).
let root: string;
let prevHome: string | undefined;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "kmq-fs-list-"));
  prevHome = process.env.HOME;
});
afterEach(() => {
  process.env.HOME = prevHome;
  rmSync(root, { recursive: true, force: true });
});

const fs = new FsController();

test("a files listing has folders first, then files, dot-entries included", async () => {
  mkdirSync(join(root, "zeta", ".git"), { recursive: true });
  mkdirSync(join(root, ".config"));
  writeFileSync(join(root, "a.md"), "");
  writeFileSync(join(root, ".env.example"), "");
  symlinkSync(join(root, "zeta"), join(root, "linked"));
  const list = await fs.list(root, undefined, "1");
  expect(list.entries).toEqual([
    { name: ".config", isRepo: false },
    { name: "linked", isRepo: true },
    { name: "zeta", isRepo: true },
    { name: ".env.example", isRepo: false, file: true },
    { name: "a.md", isRepo: false, file: true },
  ]);
  // The folder pickers' listing is unchanged: folders only, no dot-folders.
  expect((await fs.list(root)).entries.map((e) => e.name)).toEqual(["zeta"]);
});

test("a typed ~ path is the home folder", async () => {
  process.env.HOME = root;
  mkdirSync(join(root, "proj"));
  expect((await fs.list("~", undefined, "1")).path).toBe(root);
  expect((await fs.list("~/proj", undefined, "1")).path).toBe(join(root, "proj"));
});
