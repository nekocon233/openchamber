import type { Metadata, ToolPart } from '@/lib/opencode/model';
import { OPENCODE_TOOLS, isNavigationTool, normalizeToolName, recordedFileChanges, type ToolName } from '@/lib/opencode/tools';
import { hasShellEdit } from './shellEdits';

const STANDALONE_TOOL_NAMES = new Set<string>([OPENCODE_TOOLS.subagent]);

const FILE_CHANGES_ONLY_TOOL_NAMES = new Set<string>([
    'edit', 'multiedit', 'write', 'apply_patch', 'patch', 'create', 'file_write', 'notebookedit',
    'task', 'subagent', 'question', 'plan_enter', 'plan_exit', 'skill',
]);

const TASK_CHANGES = new Set(['taskcreate', 'taskupdate', 'taskstop', 'task_create', 'task_update', 'task_stop']);
export const isTaskChange = (normalizedTool: string): boolean => TASK_CHANGES.has(normalizedTool);

export const isExpandableTool = (toolName: ToolName, metadata?: Metadata): boolean => {
    return !isStaticTool(toolName, metadata);
};

export const isStandaloneTool = (toolName: ToolName, metadata?: Metadata): boolean => {
    return metadata?.openchamberToolSource !== 'mcp' && STANDALONE_TOOL_NAMES.has(normalizeToolName(toolName));
};


export const isStaticTool = (toolName: ToolName, metadata?: Metadata): boolean => {
    return metadata?.openchamberToolSource !== 'mcp' && isNavigationTool(toolName);
};

/** Whether a tool call survives the simplified transcript's routine-tool filter. */
export const showsWithFileChangesOnly = (part: Pick<ToolPart, 'tool' | 'state'>): boolean => {
    const metadata = part.state.status === 'pending' ? undefined : part.state.metadata;
    if (metadata?.openchamberToolSource === 'mcp') return true;
    const tool = normalizeToolName(part.tool);
    if (FILE_CHANGES_ONLY_TOOL_NAMES.has(tool) || isTaskChange(tool)) return true;
    return tool === OPENCODE_TOOLS.shell && (recordedFileChanges(tool, metadata) !== null || hasShellEdit(part.state.input));
};
