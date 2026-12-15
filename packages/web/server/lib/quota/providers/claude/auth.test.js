import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import os from 'os';
import path from 'path';

const spawnSync = vi.fn();
const files = new Map();
const CLAUDE_AGENT = { 'claude-agent': { type: 'oauth' } };
const openCodeAuth = vi.fn(() => CLAUDE_AGENT);

vi.mock('child_process', () => ({ spawnSync: (...args) => spawnSync(...args) }));

vi.mock('fs', () => {
  const fs = {
    existsSync: (filePath) => files.has(filePath),
    readFileSync: (filePath) => {
      if (!files.has(filePath)) throw new Error('ENOENT');
      return files.get(filePath);
    },
  };
  return { ...fs, default: fs };
});

import { configureClaudeCredentialEnvironment, findClaudeCredential, readClaudeCredentialContext } from './auth.js';

const claudeCodeBlob = (accessToken) => JSON.stringify({
  mcpOAuth: { 'linear|abc': { accessToken: 'unrelated-mcp-token' } },
  claudeAiOauth: {
    accessToken,
    refreshToken: `${accessToken}-refresh`,
    expiresAt: 1786735755912,
    subscriptionType: 'max',
  },
});

const withPlatform = (platform, run) => {
  const original = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
  try {
    return run();
  } finally {
    Object.defineProperty(process, 'platform', original);
  }
};

beforeEach(() => {
  files.clear();
  spawnSync.mockReset();
  spawnSync.mockReturnValue({ status: 44, stdout: '' });
  openCodeAuth.mockReturnValue(CLAUDE_AGENT);
  vi.stubEnv('CLAUDE_CONFIG_DIR', undefined);
  vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  configureClaudeCredentialEnvironment(() => process.env);
});

const findLocal = () => findClaudeCredential(openCodeAuth());

describe('Claude credential discovery', () => {
  it('prefers the macOS Keychain over a stale credentials file', () => {
    openCodeAuth.mockReturnValue({ anthropic: { access: 'opencode-token', label: 'Work' } });
    spawnSync.mockReturnValue({ status: 0, stdout: claudeCodeBlob('keychain-token') });
    files.set(path.join(os.homedir(), '.claude', '.credentials.json'), claudeCodeBlob('file-token'));

    const credential = withPlatform('darwin', findLocal);

    expect(credential.accessToken).toBe('keychain-token');
    expect(credential.refreshToken).toBe('keychain-token-refresh');
    expect(credential.planLabel).toBe('max');
    expect(credential.source).toBe('keychain');
    expect(credential.accountLabel).toBeUndefined();
  });

  it('reads the credentials file on Linux, where there is no Keychain', () => {
    files.set(path.join(os.homedir(), '.claude', '.credentials.json'), claudeCodeBlob('file-token'));

    const credential = withPlatform('linux', findLocal);

    expect(spawnSync).not.toHaveBeenCalled();
    expect(credential.accessToken).toBe('file-token');
    expect(credential.source).toBe('credentials-file');
  });

  it('honours CLAUDE_CONFIG_DIR when locating the credentials file', () => {
    process.env.CLAUDE_CONFIG_DIR = '/tmp/claude-home';
    files.set(path.join(path.resolve('/tmp/claude-home'), '.credentials.json'), claudeCodeBlob('custom-dir-token'));

    expect(withPlatform('linux', findLocal).accessToken).toBe('custom-dir-token');
  });

  it('reads the custom home Keychain service, using the exact override string', () => {
    // Verified with Claude Code 2.1.325: the trailing slash is part of the hash.
    process.env.CLAUDE_CONFIG_DIR = '/custom/claude';
    spawnSync.mockReturnValue({ status: 0, stdout: claudeCodeBlob('selected-token') });
    expect(withPlatform('darwin', findLocal).accessToken).toBe('selected-token');
    expect(spawnSync.mock.calls[0][1]).toEqual(['find-generic-password', '-s', 'Claude Code-credentials-7427f042', '-w']);

    process.env.CLAUDE_CONFIG_DIR += '/';
    withPlatform('darwin', findLocal);
    expect(spawnSync.mock.calls[1][1][2]).toBe('Claude Code-credentials-801f8946');
  });

  it('uses the injected home live and sanitizes reader failures', () => {
    let configDir = '/first';
    configureClaudeCredentialEnvironment(() => ({ CLAUDE_CONFIG_DIR: configDir }));
    files.set('/first/.credentials.json', claudeCodeBlob('first-token'));
    files.set('/second/.credentials.json', claudeCodeBlob('second-token'));
    expect(withPlatform('linux', findLocal).accessToken).toBe('first-token');
    configDir = '/second';
    expect(withPlatform('linux', findLocal).accessToken).toBe('second-token');
    configureClaudeCredentialEnvironment(() => { throw new Error('private value'); });
    expect(readClaudeCredentialContext()).toEqual({ configDir: null, error: 'Cannot read Claude usage environment settings.' });
    expect(findLocal()).toBeNull();
  });

  it('uses the selected home file after an unreadable or malformed Keychain entry', () => {
    process.env.CLAUDE_CONFIG_DIR = '/custom/claude';
    files.set('/custom/claude/.credentials.json', claudeCodeBlob('selected-file'));
    expect(withPlatform('darwin', findLocal).accessToken).toBe('selected-file');
    spawnSync.mockReturnValue({ status: 0, stdout: '{"mcpOAuth":{}}' });
    expect(withPlatform('darwin', findLocal).accessToken).toBe('selected-file');
    files.clear();
    expect(withPlatform('darwin', findLocal)).toBeNull();
  });

  it('never substitutes another account when an explicit home has no credential', () => {
    process.env.CLAUDE_CONFIG_DIR = '/missing/claude-home';
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'other-env-token';
    openCodeAuth.mockReturnValue({ anthropic: { access: 'other-opencode-token' } });
    spawnSync.mockImplementation((_command, args) => {
      if (args[2] === 'Claude Code-credentials') return { status: 0, stdout: claudeCodeBlob('default-token') };
      return { status: 44, stdout: '' };
    });

    expect(withPlatform('darwin', findLocal)).toBeNull();
    expect(spawnSync.mock.calls.every(([, args]) => args[2] !== 'Claude Code-credentials')).toBe(true);
  });

  it('falls back to the OpenCode auth entry when Claude Code is not signed in', () => {
    openCodeAuth.mockReturnValue({ anthropic: { access: 'opencode-token', refresh: 'opencode-refresh', expires: 1786735755912, label: 'Work' } });

    const credential = withPlatform('linux', findLocal);

    expect(credential.accessToken).toBe('opencode-token');
    expect(credential.source).toBe('opencode-auth');
    expect(credential.accountLabel).toBe('Work');
    expect(credential.planLabel).toBeNull();
  });

  it('falls back to CLAUDE_CODE_OAUTH_TOKEN last, without a refresh token', () => {
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'env-token';

    const credential = withPlatform('linux', findLocal);

    expect(credential.accessToken).toBe('env-token');
    expect(credential.refreshToken).toBeNull();
    expect(credential.source).toBe('env');
  });

  it('ignores a Keychain blob that only holds unrelated MCP tokens', () => {
    spawnSync.mockReturnValue({ status: 0, stdout: JSON.stringify({ mcpOAuth: { 'linear|abc': { accessToken: 'unrelated' } } }) });

    expect(withPlatform('darwin', findLocal)).toBeNull();
  });

  it('returns null when every source is empty', () => {
    expect(withPlatform('darwin', findLocal)).toBeNull();
  });

  it('leaves the Claude Code sign-in unread until a Claude provider is connected in OpenCode', () => {
    spawnSync.mockReturnValue({ status: 0, stdout: claudeCodeBlob('keychain-token') });
    files.set(path.join(os.homedir(), '.claude', '.credentials.json'), claudeCodeBlob('file-token'));
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'env-token';
    openCodeAuth.mockReturnValue({ 'github-copilot': { type: 'oauth', access: 'copilot-token' } });

    expect(withPlatform('darwin', findLocal)).toBeNull();
    expect(spawnSync).not.toHaveBeenCalled();

    for (const providerId of ['claude-agent', 'claude-code', 'anthropic', 'claude']) {
      openCodeAuth.mockReturnValue({ [providerId]: { type: 'api', key: 'sk-ant-key' } });
      expect(withPlatform('darwin', findLocal).source).toBe('keychain');
    }
  });

  it('uses the legacy file only when the Keychain item is missing', () => {
    files.set(path.join(os.homedir(), '.claude', '.credentials.json'), claudeCodeBlob('file-token'));

    const missing = withPlatform('darwin', findLocal);
    spawnSync.mockReturnValue({ status: 36, stdout: '' });
    const unavailable = withPlatform('darwin', findLocal);

    expect(missing.accessToken).toBe('file-token');
    expect(unavailable).toBeNull();
  });
});
