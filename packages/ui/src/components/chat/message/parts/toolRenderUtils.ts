import type { Metadata, ToolInput, ToolPart } from '@/lib/opencode/model';
import { OPENCODE_TOOLS, isChecklistTool, isNavigationTool, isTodoWriteTool, normalizeToolName, recordedFileChanges, type RecordedFileChanges, type ToolName } from '@/lib/opencode/tools';
import { hasShellEdit } from './shellEdits';
import { hasMutatingShellCommand, hasVerificationCommand, movesWorkTreeWithGit } from './shellCommands';
import { isManageTaskTool, isMutatingManageTask } from './toolRow/taskAndChecklistModel';
import { isCoordinationTool } from './toolRow/coordinationToolModel';

const STANDALONE_TOOL_NAMES = new Set<string>([OPENCODE_TOOLS.subagent]);

const FILE_OPERATION_TOOL_NAMES = new Set<string>([
    'edit', 'multiedit', 'write', 'apply_patch', 'patch', 'create', 'file_write', 'notebookedit',
]);

const NON_FILE_MILESTONE_TOOL_NAMES = new Set<string>([
    'task', 'subagent', 'question', 'plan_enter', 'plan_exit', 'skill',
    'generate_image', 'openchamber_image',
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
    if (metadata?.nativeImageView === true) return false;
    return metadata?.openchamberToolSource !== 'mcp' && isNavigationTool(toolName);
};

export const attributedFileChanges = (toolName: ToolName, input: ToolInput | undefined, metadata: Metadata | undefined): RecordedFileChanges | null => {
    const recorded = recordedFileChanges(toolName, metadata);
    return recorded && !movesWorkTreeWithGit(input) ? recorded : null;
};

type FileChangesOnlyFilterOptions = {
    hideFileOperations?: boolean;
};

/** Whether a tool call survives the simplified transcript's routine-tool filter. */
export const showsWithFileChangesOnly = (
    part: Pick<ToolPart, 'tool' | 'state'>,
    options?: FileChangesOnlyFilterOptions,
): boolean => {
    const metadata = part.state.status === 'pending' ? undefined : part.state.metadata;
    if (metadata?.openchamberToolSource === 'mcp') return true;
    const hideFileOperations = options?.hideFileOperations === true;
    const tool = normalizeToolName(part.tool);
    if (FILE_OPERATION_TOOL_NAMES.has(tool)) {
        return !hideFileOperations;
    }
    if (
        NON_FILE_MILESTONE_TOOL_NAMES.has(tool)
        || isTaskChange(tool)
        || isChecklistTool(tool)
        || isTodoWriteTool(tool)
        || isCoordinationTool(tool)
    ) {
        return true;
    }
    if (isManageTaskTool(tool)) {
        return isMutatingManageTask(part.state.input);
    }
    if (tool === OPENCODE_TOOLS.shell) {
        const { input } = part.state;
        if (hasMutatingShellCommand(input) || hasVerificationCommand(input)) return true;
        return !hideFileOperations && (attributedFileChanges(tool, input, metadata) !== null || hasShellEdit(input));
    }
    return false;
};
