import React from 'react';
import { z } from 'zod';
import { useStore } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { useDirectoryStore } from '@/sync/directory-sync-hooks';
import { isAbsoluteFilePath } from '@/lib/path-utils';
import type { Part, ToolPart } from '@/lib/opencode/model';
import { isFileChangeTool, isShellTool, recordedFileChanges, toolFileDiffs, toolInputPath } from '@/lib/opencode/tools';
import { shellFileExcerpt, shellEditTargets } from './shellEdits';
import { type IndexedReplacement, type ShellInputChange, shellPreviewFiles } from './shellInputPreview';
import { isToolDiffPreviewOversized } from './toolDiffPreview';
import { ConciseDiff } from './ConciseDiff';

const READ_WINDOW = 32;
const shellInput = z.object({ command: z.string(), workdir: z.string().optional() });

const previousBlock = (
    messages: readonly (Part[] | undefined)[], part: ToolPart, path: string, replacement: IndexedReplacement, turnTime: boolean,
): string | null => {
    if (!isAbsoluteFilePath(path) || part.state.status !== 'completed' || part.state.metadata?.nativeOutputTruncated) return null;
    const name = path.slice(path.lastIndexOf('/') + 1);
    const matches = (file: string | undefined) => file === name || file?.endsWith('/' + name);
    let budget = READ_WINDOW;
    for (const parts of messages) {
        if (!parts) return null;
        let index = parts.length;
        if (parts === messages[0]) {
            index = parts.findIndex((entry) => entry.id === part.id);
            if (index < 0) return null;
        }
        while (index > 0) {
            const prior = parts[--index];
            if (prior.type !== 'tool') continue;
            if (prior.sessionID !== part.sessionID || --budget < 0) return null;
            const { state, tool } = prior;
            const metadata = state.status === 'pending' ? undefined : state.metadata;
            const recorded = recordedFileChanges(tool, metadata);
            if (isFileChangeTool(tool) || recorded) {
                if (recorded && (recorded.unnamed || recorded.unavailable || recorded.withoutDiff.some(matches))) return null;
                const targets = toolFileDiffs(metadata);
                const target = toolInputPath(state.input);
                if ((!target && !targets.length && !recorded) || matches(target) || targets.some((entry) => matches(entry.file))) return null;
                continue;
            }
            if (!isShellTool(tool) || metadata?.openchamberToolSource === 'mcp') continue;
            const input = shellInput.safeParse(state.input).data;
            if (!input || metadata?.nativeInputTruncated || isToolDiffPreviewOversized(input.command)) return null;
            if (shellEditTargets(state.input).some((edit) => matches(edit.path) || matches(edit.from)
                || (!edit.path && (state.status !== 'error' || edit.action !== 'write')))) return null;
            if (!input.command.includes(name) || state.status !== 'completed') continue;
            if (metadata?.nativeOutputTruncated || metadata?.openchamberContentShell) return null;
            const excerpt = shellFileExcerpt(input.command, input.workdir, path, state.output);
            if (excerpt === null) continue;
            const sharedClock = turnTime && prior.messageID === part.messageID
                && state.time.start === part.state.time.start && state.time.end === part.state.time.end;
            if (!sharedClock && state.time.end > part.state.time.start) return null;
            const { start, end } = replacement;
            const from = excerpt.indexOf(start);
            const to = excerpt.indexOf(end, from + start.length);
            if (from < 0 || to < 0 || from !== excerpt.lastIndexOf(start) || to !== excerpt.lastIndexOf(end)) return null;
            return excerpt.slice(from, to);
        }
    }
    return null;
};

type PreviewFile = { path: string; rawPath: string; label: string; preview?: () => ShellInputChange[] };

export const ShellIndexedPreview = ({ part, file, replacement, directory }: {
    part: ToolPart;
    file: PreviewFile;
    replacement: IndexedReplacement;
    directory: string | undefined;
}) => {
    const store = useDirectoryStore(directory, { bootstrap: false });
    const messages = useStore(store, (state) => state.message[part.sessionID]);
    const index = React.useMemo(() => messages?.findIndex((message) => message.id === part.messageID) ?? -1, [messages, part.messageID]);
    const current = messages?.[index];
    const turnTime = current?.role === 'assistant' && current.providerID === 'codex-native' && part.state.status === 'completed'
        && part.state.time.start <= current.time.created && current.time.completed === part.state.time.end;
    const ids = React.useMemo(() => {
        const result: string[] = [];
        if (current?.role !== 'assistant' || !current.parentID) return result;
        for (let i = index; i >= 0 && i >= index - READ_WINDOW; i--) {
            const message = messages[i];
            if (message.role !== 'assistant' || message.parentID !== current.parentID) break;
            result.push(message.id);
        }
        return result;
    }, [messages, current, index]);
    const history = useStore(store, useShallow((state) => ids.map((id) => state.part[id])));
    const files = React.useMemo(() => {
        const changes = [...(file.preview?.() ?? [])];
        const before = previousBlock(history, part, file.rawPath, replacement, turnTime);
        if (before !== null && !changes.slice(0, replacement.position).some((change) => before.includes(change.before))) {
            changes.splice(replacement.position, 0, { before, after: replacement.after });
        }
        return shellPreviewFiles([{ ...file, preview: () => changes }]);
    }, [history, part, file, replacement, turnTime]);
    return files.length ? <ConciseDiff files={files} /> : null;
};
