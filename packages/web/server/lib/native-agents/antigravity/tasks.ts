import { isString } from '../../shared/guards.js';
import { agyTime, decodeAgyToolArguments } from './protocol.js';
import type { AgyTranscriptStep, AgyTranscriptToolCall } from './protocol.js';

export type AgySavedTask = {
  id: string;
  type: 'bash' | 'schedule';
  description: string;
  active: boolean;
  ambient: false;
  canStop: false;
  status: 'running' | 'completed' | 'failed' | 'unknown';
  outputAvailable: boolean;
  toolUseId: string;
  startedAt?: number;
  endedAt?: number;
};

export interface AgySavedTaskRecord {
  stepIndex: number;
  output: string;
  truncated: boolean;
  recurring?: boolean;
  completionSteps?: number[];
  task: AgySavedTask;
}

export interface AgyBackgroundActivity {
  id: string;
  type: 'bash' | 'schedule';
  description: string;
}

const taskSenderHeader = /\[Message\] timestamp=\S+ sender=([0-9a-f-]{36})\/task-(\d+) priority=\S+ content=/i;

export const agyTaskReceipt = (nativeId: string, step: number, output: string): boolean => (
  output.split(/\r?\n/).includes(`Tool is running as a background task with task id: ${nativeId}/task-${step}`)
);

export const agyBackgroundResults = (
  entries: readonly AgyTranscriptStep[],
  nativeId: string,
  inheritedTaskOwners?: ReadonlyMap<number, string>,
): Map<number, AgyTranscriptStep> => {
  const results = new Map<number, AgyTranscriptStep>();
  const header = /\[Message\] timestamp=\S+ sender=([0-9a-f-]{36})\/task-(\d+) priority=\S+ content=Task id "\1\/task-\2" finished with result:\r?\n/i;
  for (const entry of entries) {
    if (entry.type !== 'SYSTEM_MESSAGE') continue;
    const content = entry.content ?? '';
    const match = header.exec(content);
    const stepNumber = match?.[2];
    const owner = inheritedTaskOwners?.get(entry.step_index) ?? nativeId;
    if (!match || match[1] !== owner || stepNumber === undefined) continue;
    const output = content.slice(match.index + match[0].length)
      .replace(/\r?\nLog: file:\/\/[^\n]*\r?\n<\/SYSTEM_MESSAGE>\s*$/, '')
      .replace(/\r?\n<\/SYSTEM_MESSAGE>\s*$/, '');
    results.set(Number(stepNumber), { ...entry, content: output });
  }
  return results;
};

export const agyTaskMessageSteps = (
  entries: readonly AgyTranscriptStep[],
  nativeId: string,
): Map<number, number[]> => {
  const steps = new Map<number, number[]>();
  for (const entry of entries) {
    if (entry.type !== 'SYSTEM_MESSAGE') continue;
    const match = taskSenderHeader.exec(entry.content ?? '');
    const stepNumber = match?.[2];
    if (!match || match[1] !== nativeId || stepNumber === undefined) continue;
    const taskStep = Number(stepNumber);
    const list = steps.get(taskStep) ?? [];
    list.push(entry.step_index);
    steps.set(taskStep, list);
  }
  return steps;
};

const isRecurringSchedule = (call: AgyTranscriptToolCall): boolean => {
  if (call.name !== 'schedule') return false;
  const { parameters } = decodeAgyToolArguments(call.args, call.argumentsEncoded ?? true);
  return isString(parameters.CronExpression) && parameters.CronExpression.trim() !== '';
};

export const agySavedTasks = (
  entries: readonly AgyTranscriptStep[],
  nativeId: string,
  options?: { liveAfterStep?: number | undefined; hasLog?: ((stepIndex: number) => boolean) | undefined },
): AgySavedTaskRecord[] => {
  const calls = new Map<number, AgyTranscriptToolCall>();
  for (const entry of entries) {
    if (entry.type !== 'PLANNER_RESPONSE') continue;
    entry.tool_calls.forEach((call, index) => {
      if (call.name === 'run_command' || call.name === 'schedule') calls.set(entry.step_index + index + 1, call);
    });
  }
  const results = agyBackgroundResults(entries, nativeId);
  const messageSteps = agyTaskMessageSteps(entries, nativeId);
  const tasks: AgySavedTaskRecord[] = [];
  for (const entry of entries) {
    const call = calls.get(entry.step_index);
    if (entry.type !== 'GENERIC' || !call) continue;
    const id = `${nativeId}/task-${entry.step_index}`;
    const lines = (entry.content ?? '').split(/\r?\n/);
    if (!agyTaskReceipt(nativeId, entry.step_index, entry.content ?? '')) continue;
    const completion = results.get(entry.step_index);
    const notifications = (messageSteps.get(entry.step_index) ?? []).filter((step) => step > entry.step_index);
    const recurring = isRecurringSchedule(call);
    const live = options?.liveAfterStep !== undefined && entry.step_index > options.liveAfterStep;
    const active = live && (recurring || notifications.length === 0);
    const output = completion?.content ?? '';
    const exit = /^Command exited with code (-?\d+)\.\r?$/m.exec(output);
    const { title } = decodeAgyToolArguments(call.args, call.argumentsEncoded ?? true);
    const description = title ?? lines.find((line) => line.startsWith('Task Description: '))?.slice('Task Description: '.length) ?? id;
    const startedAt = agyTime(entry.created_at, Number.NaN);
    const endedAt = agyTime(completion?.created_at, Number.NaN);
    const task: AgySavedTask = {
      id: `${nativeId}_task-${entry.step_index}`,
      type: call.name === 'schedule' ? 'schedule' : 'bash',
      description,
      active,
      ambient: false,
      canStop: false,
      status: active ? 'running' : exit ? (Number(exit[1]) === 0 ? 'completed' : 'failed') : 'unknown',
      outputAvailable: output !== '' || options?.hasLog?.(entry.step_index) === true,
      toolUseId: `nag_t_${nativeId.replaceAll('-', '')}_${entry.step_index}`,
    };
    if (Number.isFinite(startedAt)) task.startedAt = startedAt;
    if (!active && Number.isFinite(endedAt)) task.endedAt = endedAt;
    const record: AgySavedTaskRecord = {
      stepIndex: entry.step_index,
      output,
      truncated: completion?.truncated_fields?.includes('content') === true || /<truncated \d+/.test(output),
      task,
    };
    if (recurring) record.recurring = true;
    if (notifications.length > 0) record.completionSteps = notifications;
    tasks.push(record);
  }
  return tasks;
};
