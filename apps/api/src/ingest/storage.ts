import fs from "node:fs/promises";
import path from "node:path";
import { config } from "../config.js";

const root = () => path.join(config.DATA_DIR, "uploads");

export async function saveFile(userId: string, versionId: string, buf: Buffer) {
  const dir = path.join(root(), userId);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, versionId);
  await fs.writeFile(file, buf, { mode: 0o600 });
  return path.relative(root(), file);
}

export const readFile = (rel: string) => fs.readFile(resolveSafe(rel));

export async function removeFile(rel: string | null | undefined) {
  if (!rel) return;
  await fs.rm(resolveSafe(rel), { force: true });
}

export async function removeUserDir(userId: string) {
  await fs.rm(path.join(root(), userId), { recursive: true, force: true });
}

function resolveSafe(rel: string) {
  const full = path.resolve(root(), rel);
  if (!full.startsWith(path.resolve(root()) + path.sep)) throw new Error("Invalid storage path");
  return full;
}
