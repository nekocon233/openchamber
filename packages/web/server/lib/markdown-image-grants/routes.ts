import express from 'express';
import { mintOutsideFileGrant } from '../fs/routes.js';
import { unwrapOpenCodeResponse } from '../opencode/response-envelope.js';
import { fitRenderPageImages, renderPageImageSources } from '../openchamber-control/render-page.js';
import { generatedImagePaths } from '../openchamber-control/generate-image.js';
import { capturedScreenshotPaths } from '../openchamber-control/screenshots.js';
import { asNonEmptyString, isRecord, isString } from '../shared/guards.js';
import { inspectLocalImage, rawFileParameters } from './inspect-image.js';
import { NativeAgentError } from '../native-agents/errors.js';
import { isNativeSessionId } from '../native-agents/ids.js';
import type { NativeMessageRecord } from '../native-agents/records.js';
import type { PageImageInspection } from '../openchamber-control/render-page.js';
import type { DirectoryValidation } from '../projects/contracts.js';
import type { Application } from '../shared/http-contracts.js';
import type { JsonObject, JsonValue } from '../shared/json-values.js';
import type { LocalImageInspection, LocalImageInspectionOptions } from './inspect-image.js';

type OutsideFileGrantOptions = NonNullable<Parameters<typeof mintOutsideFileGrant>[1]>;

export interface NativeImageGrantMessageReader {
  getSession?: (
    sessionId: string,
    directory: string,
  ) => Promise<{ directory?: string | null }>;
  loadMessages: (
    sessionId: string,
    directory: string,
    options: { limit: number; before?: string | undefined },
  ) => Promise<{
    records: NativeMessageRecord[];
    cursor: string | null;
    complete: boolean;
  }>;
}

export interface MarkdownImageGrantDependencies {
  fsPromises: LocalImageInspectionOptions['fsPromises'] & NonNullable<OutsideFileGrantOptions['fsPromises']>;
  path: typeof import('node:path');
  crypto: NonNullable<OutsideFileGrantOptions['crypto']>;
  validateDirectoryPath: (directory: string) => Promise<DirectoryValidation & { requestedDirectory?: string }>;
  buildOpenCodeUrl: (route: string, prefix: string) => string;
  getOpenCodeAuthHeaders: () => Record<string, string>;
  nativeAgentsRuntime?: NativeImageGrantMessageReader | undefined;
}

type MessageLookup = Pick<MarkdownImageGrantDependencies, 'fsPromises' | 'path' | 'buildOpenCodeUrl' | 'getOpenCodeAuthHeaders' | 'nativeAgentsRuntime'> & {
  sessionId: string;
  messageId: string;
  directory: string;
};

const isJsonRecord = (value: JsonValue | undefined): value is JsonObject => isRecord(value);
const hasErrorMessage = (value: unknown): value is { message?: unknown } => value != null;

const normalizeReferenceLabel = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();

const unescapeMarkdownDestination = (value: string) => value.replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\]^_`{|}~\\])/g, '$1');

const isEscapedAt = (value: string, index: number) => {
  let slashes = 0;
  for (let cursor = index - 1; cursor >= 0 && value[cursor] === '\\'; cursor -= 1) slashes += 1;
  return slashes % 2 === 1;
};

const findClosingBracket = (value: string, start: number) => {
  for (let cursor = start; cursor < value.length; cursor += 1) {
    if (value[cursor] === ']' && !isEscapedAt(value, cursor)) return cursor;
  }
  return -1;
};

const findInlineImageEnd = (value: string, start: number) => {
  let cursor = start;
  while (/\s/.test(value[cursor] || '')) cursor += 1;
  if (value[cursor] === ')') return cursor;

  const opener = value[cursor];
  const closer = opener === '"' ? '"' : opener === "'" ? "'" : opener === '(' ? ')' : '';
  if (!closer) return -1;
  cursor += 1;
  for (; cursor < value.length; cursor += 1) {
    if (value[cursor] !== closer || isEscapedAt(value, cursor)) continue;
    cursor += 1;
    while (/\s/.test(value[cursor] || '')) cursor += 1;
    return value[cursor] === ')' ? cursor : -1;
  }
  return -1;
};

const parseInlineDestination = (value: string, start: number) => {
  let cursor = start;
  while (/\s/.test(value[cursor] || '')) cursor += 1;
  if (value[cursor] === '<') {
    const end = value.indexOf('>', cursor + 1);
    if (end < 0) return null;
    const imageEnd = findInlineImageEnd(value, end + 1);
    return imageEnd < 0
      ? null
      : { source: unescapeMarkdownDestination(value.slice(cursor + 1, end)), end: imageEnd };
  }

  let source = '';
  let depth = 0;
  for (; cursor < value.length; cursor += 1) {
    const char = value.charAt(cursor);
    if (char === '\\' && cursor + 1 < value.length) {
      source += char + value.charAt(cursor + 1);
      cursor += 1;
      continue;
    }
    if (char === '(') {
      depth += 1;
      source += char;
      continue;
    }
    if (char === ')') {
      if (depth === 0) return { source: unescapeMarkdownDestination(source), end: cursor };
      depth -= 1;
      source += char;
      continue;
    }
    if (/\s/.test(char) && depth === 0) {
      const imageEnd = findInlineImageEnd(value, cursor);
      return imageEnd < 0 ? null : { source: unescapeMarkdownDestination(source), end: imageEnd };
    }
    source += char;
  }
  return null;
};

const parseDefinitionDestination = (value: string) => {
  const trimmed = value.trimStart();
  if (trimmed.startsWith('<')) {
    const end = trimmed.indexOf('>', 1);
    return end < 0 ? '' : unescapeMarkdownDestination(trimmed.slice(1, end));
  }
  const match = /^(?:\\.|\S)+/.exec(trimmed);
  return match ? unescapeMarkdownDestination(match[0]) : '';
};

const messageContent = (message: JsonObject): JsonValue[] => {
  if (Array.isArray(message.content)) return message.content;
  if (isString(message.text)) return [{ type: 'text', text: message.text }];
  return [];
};

const collectMarkdownLinesOutsideCode = (message: JsonObject) => {
  const lines = [];
  for (const part of messageContent(message)) {
    if (!isJsonRecord(part) || part.type !== 'text' || !isString(part.text)) continue;
    let fence: { char: string; size: number } | null = null;
    for (const line of part.text.split('\n')) {
      const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
      if (marker !== undefined) {
        if (!fence) {
          fence = { char: marker.charAt(0), size: marker.length };
        } else if (marker.charAt(0) === fence.char && marker.length >= fence.size) {
          fence = null;
        }
        continue;
      }
      if (fence) continue;
      lines.push(line.replace(/`+[^`]*`+/g, ''));
    }
  }
  return lines;
};

const markdownImageSources = (message: JsonObject) => {
  const sources = new Set<string>();
  const markdownLines = collectMarkdownLinesOutsideCode(message);
  const definitions = new Map<string, string>();
  for (const line of markdownLines) {
    const match = /^\s{0,3}\[([^\]]+)]\s*:\s*(.*)$/.exec(line);
    if (match?.[1] === undefined || match[2] === undefined) continue;
    const source = parseDefinitionDestination(match[2]);
    if (source) definitions.set(normalizeReferenceLabel(match[1]), source);
  }

  for (const line of markdownLines) {
    for (let cursor = 0; cursor < line.length; cursor += 1) {
      if (line[cursor] !== '!' || line[cursor + 1] !== '[' || isEscapedAt(line, cursor)) continue;
      const altEnd = findClosingBracket(line, cursor + 2);
      if (altEnd < 0) continue;
      const alt = line.slice(cursor + 2, altEnd);
      const next = line[altEnd + 1];
      if (next === '(') {
        const parsed = parseInlineDestination(line, altEnd + 2);
        if (parsed?.source) sources.add(parsed.source);
        cursor = parsed?.end ?? altEnd;
        continue;
      }
      let label = alt;
      if (next === '[') {
        const labelEnd = findClosingBracket(line, altEnd + 2);
        if (labelEnd < 0) continue;
        label = line.slice(altEnd + 2, labelEnd) || alt;
        cursor = labelEnd;
      } else {
        cursor = altEnd;
      }
      const source = definitions.get(normalizeReferenceLabel(label));
      if (source) sources.add(source);
    }
  }
  return sources;
};

const spilledPageHtml = (input: JsonObject | undefined) => {
  if (!isString(input?.action) || !input.action.trim().startsWith('{')) return undefined;
  let revived: JsonValue;
  try {
    revived = JSON.parse(input.action);
  } catch {
    return undefined;
  }
  if (!isJsonRecord(revived)) return undefined;
  return isJsonRecord(revived.parameters) && Object.hasOwn(revived.parameters, 'html')
    ? revived.parameters.html
    : revived.html;
};

function* imageToolParts(message: JsonObject) {
  for (const part of messageContent(message)) {
    if (!isJsonRecord(part) || part.type !== 'tool') continue;
    yield part;
    if (part.name !== 'execute' || !isJsonRecord(part.state)) continue;
    const metadata = part.state.metadata;
    if (!isJsonRecord(metadata) || !Array.isArray(metadata.toolCalls)) continue;
    for (const row of metadata.toolCalls) {
      if (!isJsonRecord(row) || !isJsonRecord(row.metadata)) continue;
      const id = asNonEmptyString(row.metadata.openchamberCallID);
      if (!id) continue;
      if (row.tool === 'openchamber_render' && isJsonRecord(row.input)) {
        yield { type: 'tool', id, name: row.tool, state: { input: row.input } };
      }
      const result = row.metadata.openchamber;
      if (row.tool === 'openchamber_image' && row.status === 'completed' && isJsonRecord(result)
        && result.action === 'image.generate' && result.ok === true) {
        const text = JSON.stringify({ ...result, data: { images: result.images } });
        yield { type: 'tool', id, name: row.tool, state: { status: 'completed', content: [{ type: 'text', text }] } };
      }
    }
  }
}

const renderPages = (message: JsonObject) => {
  const pages = new Map<JsonValue | undefined, string>();
  for (const part of imageToolParts(message)) {
    if (part.name !== 'openchamber_render') continue;
    const state = isJsonRecord(part.state) ? part.state : undefined;
    const input = isJsonRecord(state?.input) ? state.input : undefined;
    const parameters = isJsonRecord(input?.parameters) ? input.parameters : undefined;
    const html = [parameters?.html, input?.html, spilledPageHtml(input)].find(isString);
    if (html !== undefined) pages.set(part.id, html);
  }
  return pages;
};

const renderPageSources = (message: JsonObject) => {
  const sources = new Set<string>();
  for (const html of renderPages(message).values()) {
    for (const source of renderPageImageSources(html)) sources.add(source);
  }
  return sources;
};

const decodeComparablePath = (value: string) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const referenceKey = (source: string) => {
  const raw = rawFileParameters(source);
  return raw ? `raw:${raw.toString()}` : `file:${decodeComparablePath(source)}`;
};

const exactPaths = (files: string[], count = '1') => (
  files.length === Number(count) && files.every((file) => /^(?:\/|[a-z]:[\\/])/i.test(file)) ? new Set(files) : null
);

const savedMediaPaths = (message: JsonObject) => {
  const metadata = message.metadata;
  if (message.type !== 'synthetic' || !isJsonRecord(metadata) || metadata.state !== 'completed'
    || !isString(message.text)) return null;
  if (metadata.source === 'generate_video') {
    const video = /Saved (?:video|(\d+) videos): (.+)\.$/m.exec(message.text);
    if (!video?.[2]) return null;
    return exactPaths(video[1] ? video[2].split(', ') : [video[2]], video[1]);
  }
  if (metadata.source !== 'generate_image' && metadata.source !== 'experimental_image_generate') return null;
  const match = /Saved (?:image|(\d+)(?: of \d+)? images): (.+?) \([^()\r\n]+\)(?:\.$|; stopped at )/m.exec(message.text);
  if (!match?.[2]) return null;
  return exactPaths(match[2].split(', '), match[1]);
};

const comparablePath = (value: string) => {
  let text = value;
  if (/^file:\/\//i.test(text)) {
    try {
      text = new URL(text).pathname;
    } catch {
      return '';
    }
  }
  text = decodeComparablePath(text).replace(/\\/g, '/');
  return /^\/[A-Za-z]:\//.test(text) ? text.slice(1) : text;
};

const AGY_GENERATED_IMAGE_PATH_RE = /^[ \t]*Generated image is saved at[ \t]+(.+?)\.?[ \t]*$/gim;

const agyGeneratedImagePaths = (text: string): string[] => {
  const paths: string[] = [];
  for (const match of text.matchAll(AGY_GENERATED_IMAGE_PATH_RE)) {
    const target = match[1]?.trim();
    if (target) paths.push(target);
  }
  return paths;
};

const TOOL_RESULT_IMAGE_PATHS = new Map([
  ['openchamber_image', generatedImagePaths],
  ['generate_image', agyGeneratedImagePaths],
  ['openchamber_web', capturedScreenshotPaths],
  ['execute', capturedScreenshotPaths],
]);

const toolResultImageSources = (message: JsonObject) => {
  const sources = new Set<string>();
  for (const part of imageToolParts(message)) {
    if (!isJsonRecord(part) || part.type !== 'tool' || !isString(part.name)) continue;
    if (!isJsonRecord(part.state) || part.state.status !== 'completed') continue;
    const normalizedName = part.name.toLowerCase();
    if (
      normalizedName === 'read'
      && 'metadata' in part.state
      && isJsonRecord(part.state.metadata)
      && part.state.metadata.nativeImageView === true
      && isJsonRecord(part.state.input)
    ) {
      const filePath = asNonEmptyString(part.state.input.filePath);
      if (filePath) sources.add(comparablePath(filePath));
      continue;
    }
    const readPaths = TOOL_RESULT_IMAGE_PATHS.get(normalizedName);
    if (!readPaths) continue;
    for (const item of Array.isArray(part.state.content) ? part.state.content : []) {
      if (!isJsonRecord(item) || item.type !== 'text' || !isString(item.text)) continue;
      for (const source of readPaths(item.text)) sources.add(comparablePath(source));
    }
  }
  return sources;
};

const MAX_NATIVE_MESSAGE_PAGES = 10;
const NATIVE_MESSAGE_PAGE_LIMIT = 200;

const toGrantMessage = (record: NativeMessageRecord): JsonObject => {
  const content: JsonValue[] = [];
  for (const part of record.parts) {
    if (part.type === 'text') {
      content.push({ type: 'text', text: part.text });
    } else if (part.type === 'tool') {
      const state: JsonObject = {
        status: part.state.status,
        input: part.state.input,
        metadata: part.state.metadata,
      };
      if (part.state.status === 'completed') {
        state.content = [{ type: 'text', text: part.state.output }];
      }
      content.push({
        type: 'tool',
        id: part.callID || part.id,
        name: part.tool,
        state,
      });
    }
  }
  return {
    id: record.info.id,
    type: record.info.role,
    content,
  };
};

const resolveCanonicalDirectory = async (
  value: string,
  fsPromises: MarkdownImageGrantDependencies['fsPromises'],
  path: MarkdownImageGrantDependencies['path'],
): Promise<string> => {
  const resolved = path.resolve(value);
  const canonical = await fsPromises.realpath(resolved).catch(() => resolved);
  return comparablePath(canonical);
};

const sameDirectoryPath = async (
  sessionDirectory: string | null | undefined,
  requestDirectory: string,
  fsPromises: MarkdownImageGrantDependencies['fsPromises'],
  path: MarkdownImageGrantDependencies['path'],
): Promise<boolean> => {
  if (!sessionDirectory) return false;
  const [left, right] = await Promise.all([
    resolveCanonicalDirectory(sessionDirectory, fsPromises, path),
    resolveCanonicalDirectory(requestDirectory, fsPromises, path),
  ]);
  return left === right;
};

const fetchNativeMessage = async (
  nativeAgentsRuntime: NativeImageGrantMessageReader | undefined,
  sessionId: string,
  messageId: string,
  directory: string,
  fsPromises: MarkdownImageGrantDependencies['fsPromises'],
  path: MarkdownImageGrantDependencies['path'],
): Promise<JsonObject | null> => {
  if (!nativeAgentsRuntime) return null;
  if (nativeAgentsRuntime.getSession) {
    let session: { directory?: string | null };
    try {
      session = await nativeAgentsRuntime.getSession(sessionId, directory);
    } catch (error) {
      if (error instanceof NativeAgentError && error.status === 404) return null;
      throw error;
    }
    if (!await sameDirectoryPath(session.directory, directory, fsPromises, path)) {
      return null;
    }
  }
  let before: string | undefined;
  for (let pageIndex = 0; pageIndex < MAX_NATIVE_MESSAGE_PAGES; pageIndex += 1) {
    let page: Awaited<ReturnType<NativeImageGrantMessageReader['loadMessages']>>;
    try {
      const options = before
        ? { limit: NATIVE_MESSAGE_PAGE_LIMIT, before }
        : { limit: NATIVE_MESSAGE_PAGE_LIMIT };
      page = await nativeAgentsRuntime.loadMessages(sessionId, directory, options);
    } catch (error) {
      if (error instanceof NativeAgentError && error.status === 404) return null;
      throw error;
    }
    const found = page.records.find((record) => record.info.id === messageId);
    if (found) return toGrantMessage(found);
    if (page.complete || !page.cursor || page.cursor === before) return null;
    before = page.cursor;
  }
  return null;
};

const fetchMessage = async ({
  sessionId,
  messageId,
  directory,
  fsPromises,
  path,
  buildOpenCodeUrl,
  getOpenCodeAuthHeaders,
  nativeAgentsRuntime,
}: MessageLookup) => {
  if (isNativeSessionId(sessionId)) {
    return fetchNativeMessage(nativeAgentsRuntime, sessionId, messageId, directory, fsPromises, path);
  }
  const url = new URL(buildOpenCodeUrl(
    `/api/session/${encodeURIComponent(sessionId)}/message/${encodeURIComponent(messageId)}`,
    '',
  ));
  url.searchParams.set('directory', directory);
  const response = await fetch(url, {
    headers: {
      accept: 'application/json',
      'x-opencode-directory': encodeURIComponent(directory),
      ...getOpenCodeAuthHeaders(),
    },
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`OpenCode returned ${response.status}`);
  const body: JsonValue = await response.json().catch(() => null);
  const message = unwrapOpenCodeResponse(body);
  return isJsonRecord(message) && isString(message.id) ? message : null;
};

export const registerMarkdownImageGrantRoutes = (app: Application, dependencies: MarkdownImageGrantDependencies) => {
  const {
    fsPromises,
    path,
    crypto,
    validateDirectoryPath,
    buildOpenCodeUrl,
    getOpenCodeAuthHeaders,
    nativeAgentsRuntime,
  } = dependencies;

  app.post(
    '/api/openchamber/sessions/:sessionId/markdown-image-grants',
    express.json({ limit: '256kb' }),
    async (req, res) => {
      const body = isRecord(req.body) ? req.body : undefined;
      const sessionId = asNonEmptyString(req.params.sessionId);
      const messageId = asNonEmptyString(body?.messageId);
      const sources = Array.isArray(body?.sources)
        ? [...new Set(body.sources.map(asNonEmptyString).filter((source) => source !== null))]
        : [];
      const callId = asNonEmptyString(body?.callId);
      if (!sessionId || !messageId || sources.length === 0) {
        return res.status(400).json({ error: 'sessionId, messageId, and sources are required' });
      }
      const validatedDirectory = await validateDirectoryPath(asNonEmptyString(body?.directory) ?? '');
      if (!validatedDirectory.ok) {
        return res.status(400).json({ error: validatedDirectory.error || 'Invalid directory' });
      }

      try {
        const message = await fetchMessage({
          sessionId,
          messageId,
          directory: validatedDirectory.directory,
          fsPromises,
          path,
          buildOpenCodeUrl,
          getOpenCodeAuthHeaders,
          nativeAgentsRuntime,
        });
        const saved = message && !callId ? savedMediaPaths(message) : null;
        if (!message || message.id !== messageId || (message.type !== 'assistant' && !saved)) {
          return res.status(404).json({ error: 'Assistant message not found' });
        }
        const inspect = (source: string) => inspectLocalImage({
          source,
          directory: validatedDirectory.directory,
          requestedDirectory: validatedDirectory.requestedDirectory,
          fsPromises,
          path,
        }).catch((): LocalImageInspection => ({ status: 'error' }));
        let check: (source: string) => LocalImageInspection | PageImageInspection | Promise<LocalImageInspection>;
        if (saved) {
          check = (source) => saved.has(source) ? inspect(encodeURIComponent(source)) : { status: 'error' };
        } else if (callId) {
          const html = renderPages(message).get(callId);
          if (html === undefined) return res.status(404).json({ error: 'Page not found' });
          const { images } = await fitRenderPageImages(html, inspect);
          const checked = new Map(images.map((image) => [image.source, image]));
          check = (source) => checked.get(source) ?? { status: 'error' };
        } else {
          const referenced = new Set([...markdownImageSources(message), ...renderPageSources(message)].map(referenceKey));
          const generated = toolResultImageSources(message);
          check = (source) => {
            if (referenced.has(referenceKey(source))) return inspect(source);
            if (!rawFileParameters(source) && generated.has(comparablePath(source))) return inspect(source);
            return { status: 'error' };
          };
        }
        const results = [];
        for (const source of sources) {
          try {
            const inspected = await check(source);
            if (inspected.status !== 'ready') {
              results.push({ source, status: inspected.status });
              continue;
            }
            const grant = inspected.outsideWorkspace
              ? await mintOutsideFileGrant(inspected.path, { fsPromises, crypto })
              : null;
            results.push({
              source,
              status: 'ready',
              path: inspected.path,
              outsideFileGrant: grant?.outsideFileGrant,
              expiresAt: grant?.expiresAt,
            });
          } catch {
            results.push({ source, status: 'error' });
          }
        }
        return res.json({ results });
      } catch (error) {
        if (error instanceof NativeAgentError && (error.status === 400 || error.status === 404)) {
          return res.status(error.status).json({ error: error.message });
        }
        console.warn('[MarkdownImageGrants] failed to prepare images:', (hasErrorMessage(error) && error.message) || error);
        return res.status(503).json({ error: 'Failed to prepare session images' });
      }
    },
  );
};
