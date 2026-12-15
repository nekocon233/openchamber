import { isProviderString } from './mappers.js';
import type { SourceControlJson, SourceControlMutationTarget } from '@openchamber/sdk';
import type { GitHubEnvelope } from './contracts.js';

export type MutationTarget = SourceControlMutationTarget;

export type MergeMethod = 'merge' | 'squash' | 'rebase';

export type AutoMergeRequest = { enabledAt: string; mergeMethod: string };

export type Credential = { accountId: string; credentialRevision: number };

export const isArray = (value: unknown): value is unknown[] => Array.isArray(value);

export const mutationError = (message: string, code = 'INVALID_SOURCE_CONTROL_MUTATION_CONTEXT', status = 400) => Object.assign(new Error(message), { code, status });

export function commentText(value: SourceControlJson | undefined, required: true, maxLength: number): string;
export function commentText(value: SourceControlJson | undefined, required: boolean, maxLength: number): string | undefined;
export function commentText(value: SourceControlJson | undefined, required: boolean, maxLength: number) {
  if (value === undefined && !required) return undefined;
  if (!isProviderString(value) || !value.trim()) throw mutationError('body is required');
  if (value.length > maxLength) throw mutationError('body is too long');
  return value;
}

export const optionalText = (value: GitHubEnvelope['data'], name: string, trim = false) => {
  if (value === undefined) return undefined;
  if (!isProviderString(value)) throw mutationError(`${name} is invalid`);
  const normalized = trim ? value.trim() : value;
  if (trim && !normalized) throw mutationError(`${name} is invalid`);
  return normalized;
};
