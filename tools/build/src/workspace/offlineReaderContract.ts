import { isProjectInstanceId, isWorkspaceId } from './identity';
import type { ProjectInstanceRef } from './identity';
import { LocatorValidationError, parseLocator } from './locators';
import type { NormalizedRelativePath, PackageDigest, ProjectLocator } from './locators';

export const OFFLINE_READER_CONTRACT_MAJOR = 1;

export const OFFLINE_READER_LIMITS = Object.freeze({
  fileBytes: 2 * 1024 * 1024,
  inputBytes: 8 * 1024 * 1024,
  outputBytes: 64 * 1024,
  files: 256,
  summaries: 50,
  depth: 8
});

/** Installed metadata. The host supplies the digest of the containing package. */
export interface OfflineReaderDeclaration {
  readonly readerId: string;
  readonly readerContractMajor: number;
  readonly kinds: readonly string[];
  readonly dataFormatVersions: readonly string[];
  readonly readerEntry: NormalizedRelativePath;
  readonly packageDigest: PackageDigest;
}

export interface OfflineReaderDependency {
  readonly relativePath: NormalizedRelativePath;
  readonly sha256: string;
}

export interface OfflineReaderFile extends OfflineReaderDependency {
  readonly content: string;
}

export interface OfflineReaderInput {
  readonly readerContractMajor: typeof OFFLINE_READER_CONTRACT_MAJOR;
  readonly kind: string;
  readonly dataFormatVersion: string;
  readonly project: ProjectInstanceRef;
  readonly providerId: string;
  readonly files: readonly OfflineReaderFile[];
  readonly cursor?: string;
}

export interface OfflineReaderSummary {
  readonly locator: ProjectLocator;
  readonly title: string;
  readonly summary?: string;
}

export interface OfflineReaderOutput {
  readonly summaries: readonly OfflineReaderSummary[];
  readonly dependencies: readonly OfflineReaderDependency[];
  readonly nextCursor?: string;
  readonly partialReasons?: readonly string[];
}

export class OfflineReaderValidationError extends Error {
  readonly name = 'OfflineReaderValidationError';

  constructor(readonly field: string) {
    super(`Invalid offline reader field: ${field}`);
  }
}

const encoder = new TextEncoder();
const utf8Bytes = (text: string): number => encoder.encode(text).byteLength;
const invalid = (field: string): never => { throw new OfflineReaderValidationError(field); };

// Measure the compact JSON wire shape without serializing an unchecked object or recursing past the depth cap.
function boundWire(value: unknown, limit: number, field: string): void {
  let remaining = limit;
  function charge(count: number): void {
    remaining -= count;
    if (remaining < 0) invalid(`${field}.bytes`);
  }
  function stringBytes(value: string): void {
    if (value.length > remaining) invalid(`${field}.bytes`);
    charge(utf8Bytes(JSON.stringify(value)));
  }
  function visit(item: unknown, depth: number): void {
    if (depth > OFFLINE_READER_LIMITS.depth) invalid(`${field}.depth`);
    if (typeof item === 'string') return stringBytes(item);
    if (typeof item === 'boolean' || item === null || (typeof item === 'number' && Number.isFinite(item))) {
      return charge(String(item).length);
    }
    if (typeof item !== 'object' || item === null) return invalid(field);
    charge(2);
    if (Array.isArray(item)) {
      if (item.length > remaining) invalid(`${field}.bytes`);
      if (item.length) charge(item.length - 1);
      for (let i = 0; i < item.length; i++) visit(dataProperty(item, String(i), field), depth + 1);
      return;
    }
    assertPlain(item, field);
    let first = true;
    for (const key in item) {
      if (!Object.prototype.hasOwnProperty.call(item, key)) continue;
      charge(first ? 1 : 2);
      first = false;
      stringBytes(key);
      visit(dataProperty(item, key, field), depth + 1);
    }
  }
  visit(value, 0);
}

function assertPlain(value: object, field: string): void {
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) invalid(field);
}

function dataProperty(value: object, key: string, field: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (!descriptor?.enumerable || !('value' in descriptor)) return invalid(field);
  return descriptor.value;
}

function record(value: unknown, field: string, keys: readonly string[]): Readonly<Record<string, unknown>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return invalid(field);
  assertPlain(value, field);
  return Object.fromEntries(Reflect.ownKeys(value).map((key) => {
    if (typeof key !== 'string' || !keys.includes(key)) return invalid(field);
    return [key, dataProperty(value, key, field)];
  }));
}

function items<T>(value: unknown, field: string, limit: number, parse: (entry: unknown, field: string) => T): T[] {
  if (!Array.isArray(value) || value.length > limit || Reflect.ownKeys(value).length !== value.length + 1) return invalid(field);
  return Array.from({ length: value.length }, (_, i) => parse(dataProperty(value, String(i), field), `${field}[${i}]`));
}

function token(value: unknown, field: string): string {
  return typeof value === 'string' && value.trim().length > 0 && !value.includes('\0') ? value : invalid(field);
}

function path(value: unknown, field: string): NormalizedRelativePath {
  const text = token(value, field);
  if (/[\\:<>"|?*]/u.test(text) || Array.from(text).some((char) => char.charCodeAt(0) < 32)
    || !text.split('/').every((part) => part.length > 0 && !/[. ]$/u.test(part))) return invalid(field);
  return text as NormalizedRelativePath;
}

function digest(value: unknown, field: string): PackageDigest {
  return typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value) ? value as PackageDigest : invalid(field);
}

function unique(values: readonly string[], field: string): void {
  if (new Set(values).size !== values.length) invalid(field);
}

function parseDependency(entry: Readonly<Record<string, unknown>>, field: string): OfflineReaderDependency {
  return { relativePath: path(entry.relativePath, `${field}.relativePath`), sha256: digest(entry.sha256, `${field}.sha256`) };
}

export function parseOfflineReaderDeclaration(value: unknown): OfflineReaderDeclaration {
  boundWire(value, OFFLINE_READER_LIMITS.outputBytes, 'reader');
  const raw = record(value, 'reader', ['readerId', 'readerContractMajor', 'kinds', 'dataFormatVersions', 'readerEntry', 'packageDigest']);
  const { readerContractMajor } = raw;
  if (typeof readerContractMajor !== 'number' || !Number.isSafeInteger(readerContractMajor) || readerContractMajor < 1) return invalid('readerContractMajor');
  const kinds = items(raw.kinds, 'kinds', OFFLINE_READER_LIMITS.files, token);
  const dataFormatVersions = items(raw.dataFormatVersions, 'dataFormatVersions', OFFLINE_READER_LIMITS.files, token);
  if (!kinds.length || !dataFormatVersions.length) return invalid('reader.support');
  unique(kinds, 'kinds');
  unique(dataFormatVersions, 'dataFormatVersions');
  return {
    readerId: token(raw.readerId, 'readerId'), readerContractMajor, kinds, dataFormatVersions,
    readerEntry: path(raw.readerEntry, 'readerEntry'), packageDigest: digest(raw.packageDigest, 'packageDigest')
  };
}

/** Shape and size only. The broker owns the file allowlist, snapshot reads, and hash computation. */
export function parseOfflineReaderInput(value: unknown): OfflineReaderInput {
  boundWire(value, OFFLINE_READER_LIMITS.inputBytes, 'input');
  const raw = record(value, 'input', ['readerContractMajor', 'kind', 'dataFormatVersion', 'project', 'providerId', 'files', 'cursor']);
  if (raw.readerContractMajor !== OFFLINE_READER_CONTRACT_MAJOR) return invalid('readerContractMajor');
  const { workspaceId, projectInstanceId } = record(raw.project, 'project', ['workspaceId', 'projectInstanceId']);
  if (!isWorkspaceId(workspaceId) || !isProjectInstanceId(projectInstanceId)) return invalid('project');
  const files = items(raw.files, 'files', OFFLINE_READER_LIMITS.files, (file, field): OfflineReaderFile => {
    const raw = record(file, field, ['relativePath', 'sha256', 'content']);
    const { content } = raw;
    if (typeof content !== 'string' || content.length > OFFLINE_READER_LIMITS.fileBytes
      || utf8Bytes(content) > OFFLINE_READER_LIMITS.fileBytes) return invalid(`${field}.content`);
    return { ...parseDependency(raw, field), content };
  });
  unique(files.map((file) => file.relativePath), 'files.relativePath');
  return {
    readerContractMajor: OFFLINE_READER_CONTRACT_MAJOR, project: { workspaceId, projectInstanceId }, files,
    kind: token(raw.kind, 'kind'), dataFormatVersion: token(raw.dataFormatVersion, 'dataFormatVersion'),
    providerId: token(raw.providerId, 'providerId'),
    ...('cursor' in raw ? { cursor: token(raw.cursor, 'cursor') } : {})
  };
}

/** Check returned locators and dependency claims against the particular host snapshot sent to the reader. */
export function parseOfflineReaderOutput(value: unknown, input: OfflineReaderInput): OfflineReaderOutput {
  boundWire(value, OFFLINE_READER_LIMITS.outputBytes, 'output');
  const raw = record(value, 'output', ['summaries', 'dependencies', 'nextCursor', 'partialReasons']);
  const summaries = items(raw.summaries, 'summaries', OFFLINE_READER_LIMITS.summaries, (summary, field): OfflineReaderSummary => {
    const entry = record(summary, field, ['locator', 'title', 'summary']);
    let locator;
    try {
      locator = parseLocator(entry.locator);
    } catch (error) {
      if (error instanceof LocatorValidationError) return invalid(`${field}.locator.${error.field}`);
      throw error;
    }
    if (locator.scope !== 'project' || locator.workspaceId !== input.project.workspaceId
      || locator.projectInstanceId !== input.project.projectInstanceId || locator.providerId !== input.providerId
      || locator.kind !== input.kind) return invalid(`${field}.locator`);
    if ('summary' in entry && typeof entry.summary !== 'string') return invalid(`${field}.summary`);
    return { locator, title: token(entry.title, `${field}.title`), ...(typeof entry.summary === 'string' ? { summary: entry.summary } : {}) };
  });
  const files = new Map(input.files.map((file) => [file.relativePath, file.sha256]));
  const dependencies = items(raw.dependencies, 'dependencies', OFFLINE_READER_LIMITS.files, (dependency, field) => {
    const parsed = parseDependency(record(dependency, field, ['relativePath', 'sha256']), field);
    if (files.get(parsed.relativePath) !== parsed.sha256) return invalid(field);
    return parsed;
  });
  unique(dependencies.map((dependency) => dependency.relativePath), 'dependencies.relativePath');
  return { summaries, dependencies,
    ...('nextCursor' in raw ? { nextCursor: token(raw.nextCursor, 'nextCursor') } : {}),
    ...('partialReasons' in raw ? { partialReasons: items(raw.partialReasons, 'partialReasons', 50, token) } : {}) };
}
