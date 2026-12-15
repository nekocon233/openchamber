import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { spawnGit, type GitProcess } from '../git-process/index.js';
import type { TrustedDirectoriesOptions } from './network-execution-contracts.js';

export const occupied = <Value>(value: Value | undefined): Value => {
  if (value === undefined) throw new TypeError('Git execution invariant value is missing');
  return value;
};
export type ErrorFields = {
  code?: unknown; message?: unknown; reason?: unknown; status?: unknown;
  cancelled?: unknown; timedOut?: unknown; stderr?: unknown; stdout?: unknown;
  hydrationHandled?: unknown;
};
export const hasErrorFields = (value: unknown): value is ErrorFields => value !== null && value !== undefined;
export const errorFields = <Value>(value: Value): ErrorFields => hasErrorFields(value) ? value : {};

const TRUSTED_DIRECTORIES_READ_TIMEOUT_MS = 5_000;
const gitConfigValue = (value: string) => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

export const createTrustedDirectoriesConfig = ({
  gitBinary = 'git',
  inheritedEnv = process.env,
  spawnImpl = spawnGit,
  fsImpl = fs,
  pathImpl = path,
  tmpdir = os.tmpdir,
}: TrustedDirectoriesOptions = {}) => {
  let directory: string | null = null;
  const readValues = () => new Promise<string[]>((resolve) => {
    let child: GitProcess;
    try {
      child = spawnImpl(gitBinary, ['config', '--null', '--includes', '--get-all', 'safe.directory'], {
        cwd: tmpdir(), env: { ...inheritedEnv }, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      resolve([]);
      return;
    }
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => child.kill(), TRUSTED_DIRECTORIES_READ_TIMEOUT_MS);
    timer.unref?.();
    child.stdout?.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.once('error', () => {
      clearTimeout(timer);
      resolve([]);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      resolve(code === 0 ? Buffer.concat(chunks).toString('utf8').split('\0').slice(0, -1) : []);
    });
  });
  const write = async (content: string) => {
    directory ??= await fsImpl.mkdtemp(pathImpl.join(tmpdir(), 'openchamber-git-trust-'));
    const target = pathImpl.join(directory, 'config');
    const temporary = `${target}.${crypto.randomUUID()}.tmp`;
    await fsImpl.writeFile(temporary, content, { encoding: 'utf8', mode: 0o600 });
    await fsImpl.rename(temporary, target);
    return target;
  };
  return async () => {
    const values = (await readValues()).filter((value) => !/[\r\n]/.test(value));
    if (values.length === 0) return null;
    const content = `[safe]\n${values.map((value) => `\tdirectory = ${gitConfigValue(value)}\n`).join('')}`;
    try {
      return await write(content);
    } catch (cause) {
      const error = errorFields(cause);
      if (error?.code !== 'ENOENT') throw cause;
      directory = null;
      return write(content);
    }
  };
};
