import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { Buffer } from 'node:buffer';
import console from 'node:console';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export const CATALOG_SCHEMA_VERSION = 1;
export const DEFAULT_RELEASE_REPOSITORY = 'Little-Princess-Studio/medot-official-plugin-registry';
export const DEFAULT_RELEASE_BASE = `https://github.com/${DEFAULT_RELEASE_REPOSITORY}/releases/download`;
export const MAX_CATALOG_BYTES = 1024 * 1024;

const MAX_ASSET_NAME_LENGTH = 255;
const REPOSITORY_OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/u;
const REPOSITORY_NAME = /^[A-Za-z0-9._-]{1,100}$/u;
const GITHUB_RELEASE_URL = /^https:\/\/github\.com\/([^/?#\s\\]+)\/([^/?#\s\\]+)\/releases\/download\/([^/?#\s\\]+)\/([^/?#\s\\]+)$/u;
const MAX_ENVELOPE_BYTES = 768 * 1024 * 1024;
const MAX_U64 = 18446744073709551615n;
const MAX_FILES = 4096;
const MAX_FILES_BYTES = 512 * 1024 * 1024;
const MAX_NAME_LENGTH = 200;
const MAX_DESCRIPTION_LENGTH = 4000;
const PLUGIN_ID = /^[A-Za-z0-9_.-]{1,128}$/u;
const VERSION = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/u;
const SHA256 = /^[a-f0-9]{64}$/u;
const TAG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const BACKEND_BINARY = /^[A-Za-z0-9_-]+$/u;
const TARGETS = new Set([
  'any',
  'windows-x86_64',
  'windows-aarch64',
  'macos-x86_64',
  'macos-aarch64',
  'linux-x86_64',
  'linux-aarch64'
]);

export class CatalogError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'CatalogError';
    this.code = code;
  }
}

function fail(code, message) {
  throw new CatalogError(code, message);
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

function validPluginId(value) {
  return typeof value === 'string' && value !== '.' && value !== '..' && PLUGIN_ID.test(value);
}

function requireText(value, code, label, maxLength) {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > maxLength) {
    fail(code, `${label} must be a non-empty string of at most ${maxLength} characters`);
  }
  return value.trim();
}

function requireTag(value) {
  if (typeof value !== 'string' || !TAG.test(value)) {
    fail('invalid_tag', '--tag must start with a letter or digit and contain only letters, digits, dots, underscores, or hyphens');
  }
  return value;
}

function requireRepository(value, code, label) {
  if (typeof value !== 'string') {
    fail(code, `${label} must be a GitHub owner/repo`);
  }
  const parts = value.split('/');
  if (parts.length !== 2
    || !REPOSITORY_OWNER.test(parts[0])
    || !REPOSITORY_NAME.test(parts[1])
    || parts[1] === '.'
    || parts[1] === '..') {
    fail(code, `${label} must be a GitHub owner/repo: the owner may use letters, digits, and single hyphens; the repository may use letters, digits, dots, underscores, and hyphens`);
  }
  return value;
}

function requireVisibility(value, code, label) {
  if (value !== 'public' && value !== 'private') {
    fail(code, `${label} must be 'public' or 'private'`);
  }
  return value;
}

function repositoryKey(value) {
  const [owner, repo] = value.split('/');
  return `${owner.toLowerCase()}/${repo.toLowerCase()}`;
}

function sameRepository(left, right) {
  return repositoryKey(left) === repositoryKey(right);
}

function releaseBase(repository) {
  return `https://github.com/${repository}/releases/download`;
}

function pluginSourceMetadata(existing, repository, visibility) {
  const metadata = {};
  if (existing?.repository !== undefined || repository !== DEFAULT_RELEASE_REPOSITORY) {
    metadata.repository = repository;
  }
  if (existing?.visibility !== undefined || visibility !== 'public') {
    metadata.visibility = visibility;
  }
  return metadata;
}

function requireVersion(value, code, label) {
  if (typeof value !== 'string' || value.length > 62 || !VERSION.test(value)) {
    fail(code, `${label} must be a strict x.y.z numeric version`);
  }
  const parts = value.split('.').map((part) => BigInt(part));
  if (parts.some((part) => part > MAX_U64)) {
    fail(code, `${label} components must each fit an unsigned 64-bit integer`);
  }
  return parts;
}

function compareVersions(left, right) {
  for (let index = 0; index < 3; index += 1) {
    if (left[index] < right[index]) return -1;
    if (left[index] > right[index]) return 1;
  }
  return 0;
}

function requireSdkVersion(value, code, label) {
  if (!Number.isInteger(value) || value < 1) {
    fail(code, `${label} must be a positive integer`);
  }
  return value;
}

function requireTarget(value, code, label) {
  if (typeof value !== 'string' || !TARGETS.has(value)) {
    fail(code, `${label} must be 'any' or one of: ${[...TARGETS].filter((target) => target !== 'any').join(', ')}`);
  }
  return value;
}

function isSafeRelativePath(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 1024) return false;
  if (value.includes('\\') || value.includes(':') || value.includes('\0')) return false;
  return value.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..');
}

function assertKnownKeys(value, allowed, code, label) {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) fail(code, `${label} has unknown field '${key}'`);
  }
}

function sameStringSet(left, right) {
  if (left.length !== right.length) return false;
  const values = new Set(left);
  if (values.size !== left.length) return false;
  return right.every((value) => values.has(value));
}

function artifactOrder(left, right) {
  if (left.target === right.target) return 0;
  if (left.target === 'any') return -1;
  if (right.target === 'any') return 1;
  return left.target.localeCompare(right.target);
}

function normalizeArtifact(artifact) {
  return {
    target: artifact.target,
    url: artifact.url,
    size: artifact.size,
    sha256: artifact.sha256
  };
}

function normalizePlugin(plugin) {
  return {
    pluginId: plugin.pluginId,
    name: plugin.name,
    description: plugin.description,
    version: plugin.version,
    sdkVersion: plugin.sdkVersion,
    dependencies: [...plugin.dependencies],
    ...(plugin.repository === undefined ? {} : { repository: plugin.repository }),
    ...(plugin.visibility === undefined ? {} : { visibility: plugin.visibility }),
    artifacts: [...plugin.artifacts].map(normalizeArtifact).sort(artifactOrder)
  };
}

function parseReleaseUrl(value, code, label) {
  const shape = 'https://github.com/<owner>/<repo>/releases/download/<tag>/<file>';
  if (typeof value !== 'string' || value.length > 2048) {
    fail(code, `${label} must be an ${shape} URL`);
  }
  const match = GITHUB_RELEASE_URL.exec(value);
  if (match === null) {
    fail(code, `${label} must be an ${shape} URL`);
  }
  const [, owner, repo, tag, fileName] = match;
  const repository = requireRepository(`${owner}/${repo}`, code, `${label} repository`);
  if (!TAG.test(tag)) {
    fail(code, `${label} has an invalid release tag`);
  }
  if (fileName === '.' || fileName === '..' || fileName.length > MAX_ASSET_NAME_LENGTH) {
    fail(code, `${label} has an invalid release asset name`);
  }
  return { repository, tag, fileName };
}

function validateCatalogPlugin(plugin) {
  if (!isRecord(plugin)) fail('invalid_catalog', 'Each catalog plugin must be an object');
  assertKnownKeys(plugin, new Set(['pluginId', 'name', 'description', 'version', 'sdkVersion', 'dependencies', 'repository', 'visibility', 'artifacts']), 'invalid_catalog', 'Catalog plugin');
  if (!validPluginId(plugin.pluginId)) fail('invalid_catalog', 'Catalog plugin has an invalid pluginId');
  requireText(plugin.name, 'invalid_catalog', `Catalog plugin ${plugin.pluginId} name`, MAX_NAME_LENGTH);
  requireText(plugin.description, 'invalid_catalog', `Catalog plugin ${plugin.pluginId} description`, MAX_DESCRIPTION_LENGTH);
  requireVersion(plugin.version, 'invalid_catalog', `Catalog plugin ${plugin.pluginId} version`);
  requireSdkVersion(plugin.sdkVersion, 'invalid_catalog', `Catalog plugin ${plugin.pluginId} sdkVersion`);
  if (!Array.isArray(plugin.dependencies)) {
    fail('invalid_catalog', `Catalog plugin ${plugin.pluginId} dependencies must be an array`);
  }
  if (plugin.dependencies.some((dependency) => !validPluginId(dependency) || dependency === plugin.pluginId)
    || new Set(plugin.dependencies).size !== plugin.dependencies.length) {
    fail('invalid_catalog', `Catalog plugin ${plugin.pluginId} dependencies must be unique valid plugin IDs other than itself`);
  }
  const declaredRepository = plugin.repository === undefined
    ? DEFAULT_RELEASE_REPOSITORY
    : requireRepository(plugin.repository, 'invalid_catalog', `Catalog plugin ${plugin.pluginId} repository`);
  if (plugin.visibility !== undefined) {
    requireVisibility(plugin.visibility, 'invalid_catalog', `Catalog plugin ${plugin.pluginId} visibility`);
  }
  if (!Array.isArray(plugin.artifacts) || plugin.artifacts.length === 0) {
    fail('invalid_catalog', `Catalog plugin ${plugin.pluginId} must have at least one artifact`);
  }
  const targets = new Set();
  for (const artifact of plugin.artifacts) {
    if (!isRecord(artifact)) fail('invalid_catalog', `Catalog plugin ${plugin.pluginId} artifact must be an object`);
    assertKnownKeys(artifact, new Set(['target', 'url', 'size', 'sha256']), 'invalid_catalog', `Catalog plugin ${plugin.pluginId} artifact`);
    requireTarget(artifact.target, 'invalid_catalog', `Catalog plugin ${plugin.pluginId} artifact target`);
    if (targets.has(artifact.target)) fail('invalid_catalog', `Catalog plugin ${plugin.pluginId} has duplicate target '${artifact.target}'`);
    targets.add(artifact.target);
    const release = parseReleaseUrl(artifact.url, 'invalid_catalog', `Catalog plugin ${plugin.pluginId} artifact URL`);
    if (!sameRepository(release.repository, declaredRepository)) {
      fail('repository_mismatch', `Catalog plugin ${plugin.pluginId} artifact URL points at '${release.repository}' but the plugin declares '${declaredRepository}'`);
    }
    if (!Number.isInteger(artifact.size) || artifact.size < 1) {
      fail('invalid_catalog', `Catalog plugin ${plugin.pluginId} artifact size must be a positive integer`);
    }
    if (typeof artifact.sha256 !== 'string' || !SHA256.test(artifact.sha256)) {
      fail('invalid_catalog', `Catalog plugin ${plugin.pluginId} artifact sha256 must be 64 lowercase hex characters`);
    }
  }
}

function assertNoDependencyCycles(plugins) {
  const graph = new Map(plugins.map((plugin) => [plugin.pluginId, plugin.dependencies]));
  const state = new Map();
  const visit = (pluginId, stack) => {
    const current = state.get(pluginId);
    if (current === 'done') return;
    if (current === 'visiting') {
      fail('dependency_cycle', `Dependency cycle: ${[...stack, pluginId].join(' -> ')}`);
    }
    state.set(pluginId, 'visiting');
    for (const dependency of graph.get(pluginId) ?? []) visit(dependency, [...stack, pluginId]);
    state.set(pluginId, 'done');
  };
  for (const pluginId of graph.keys()) visit(pluginId, []);
}

function validateCatalog(catalog) {
  if (!isRecord(catalog)) fail('invalid_catalog', 'Catalog must be a JSON object');
  assertKnownKeys(catalog, new Set(['schemaVersion', 'plugins']), 'invalid_catalog', 'Catalog');
  if (catalog.schemaVersion !== CATALOG_SCHEMA_VERSION) {
    fail('invalid_catalog', `Catalog schemaVersion must be ${CATALOG_SCHEMA_VERSION}`);
  }
  if (!Array.isArray(catalog.plugins)) fail('invalid_catalog', 'Catalog plugins must be an array');
  const ids = new Set();
  for (const plugin of catalog.plugins) {
    validateCatalogPlugin(plugin);
    if (ids.has(plugin.pluginId)) fail('invalid_catalog', `Catalog has duplicate pluginId '${plugin.pluginId}'`);
    ids.add(plugin.pluginId);
  }
  for (const plugin of catalog.plugins) {
    for (const dependency of plugin.dependencies) {
      if (!ids.has(dependency)) {
        fail('missing_dependency', `Catalog plugin '${plugin.pluginId}' depends on missing plugin '${dependency}'`);
      }
    }
  }
  assertNoDependencyCycles(catalog.plugins);
  return catalog.plugins;
}

function validateArtifact(bytes, artifactPath) {
  const label = `Artifact ${artifactPath}`;
  if (bytes.length === 0) fail('invalid_artifact', `${label} is empty`);
  if (bytes.length > MAX_ENVELOPE_BYTES) fail('invalid_artifact', `${label} exceeds the 768 MiB envelope limit`);
  let envelope;
  try {
    envelope = JSON.parse(bytes.toString('utf8'));
  } catch {
    fail('invalid_artifact', `${label} is not valid JSON`);
  }
  if (!isRecord(envelope)) fail('invalid_artifact', `${label} must contain a JSON object`);
  if (envelope.formatVersion !== 1) fail('invalid_artifact', `${label} must use formatVersion 1`);
  if (!isRecord(envelope.descriptor)) fail('invalid_artifact', `${label} has no descriptor object`);
  if (!Array.isArray(envelope.files) || envelope.files.length === 0 || envelope.files.length > MAX_FILES) {
    fail('invalid_artifact', `${label} must contain between 1 and ${MAX_FILES} files`);
  }

  const descriptor = envelope.descriptor;
  if (descriptor.version !== 1) fail('invalid_artifact', `${label} descriptor version must be 1`);
  if (!validPluginId(descriptor.pluginId)) fail('invalid_artifact', `${label} descriptor pluginId is invalid`);
  const version = descriptor.packageVersion;
  requireVersion(version, 'invalid_artifact', `${label} descriptor packageVersion`);
  const sdkVersion = requireSdkVersion(descriptor.sdkVersion, 'invalid_artifact', `${label} descriptor sdkVersion`);
  if (!Array.isArray(descriptor.templateIds)
    || descriptor.templateIds.some((templateId) => !validPluginId(templateId))
    || new Set(descriptor.templateIds).size !== descriptor.templateIds.length) {
    fail('invalid_artifact', `${label} descriptor templateIds must be unique valid IDs`);
  }
  if (!isSafeRelativePath(descriptor.frontend)) fail('invalid_artifact', `${label} descriptor frontend must be a safe relative path`);
  const dependencies = descriptor.dependencies ?? [];
  if (!Array.isArray(dependencies)
    || dependencies.some((dependency) => !validPluginId(dependency) || dependency === descriptor.pluginId)
    || new Set(dependencies).size !== dependencies.length) {
    fail('invalid_artifact', `${label} descriptor dependencies must be unique valid plugin IDs other than itself`);
  }
  const styles = descriptor.styles ?? [];
  if (!Array.isArray(styles)
    || styles.some((style) => !isSafeRelativePath(style))
    || new Set(styles).size !== styles.length) {
    fail('invalid_artifact', `${label} descriptor styles must be unique safe relative paths`);
  }
  const backend = descriptor.backend;
  if (backend !== undefined && (!isRecord(backend) || typeof backend.binary !== 'string' || !BACKEND_BINARY.test(backend.binary))) {
    fail('invalid_artifact', `${label} descriptor backend must declare a valid binary stem`);
  }
  const target = descriptor.target;
  if (target !== undefined) {
    requireTarget(target, 'invalid_artifact', `${label} descriptor target`);
    if (backend === undefined) fail('invalid_artifact', `${label} declares a target without a backend`);
    if (target === 'any') fail('invalid_artifact', `${label} declares target 'any' for a native backend`);
  }
  if (backend !== undefined && target === undefined) {
    fail('invalid_artifact', `${label} declares a backend without a target`);
  }

  const paths = new Set();
  let totalBytes = 0;
  for (const file of envelope.files) {
    if (!isRecord(file)) fail('invalid_artifact', `${label} contains a non-object file entry`);
    if (!isSafeRelativePath(file.path)) fail('invalid_artifact', `${label} contains an unsafe file path`);
    if (paths.has(file.path)) fail('invalid_artifact', `${label} contains duplicate file path '${file.path}'`);
    paths.add(file.path);
    if (typeof file.sha256 !== 'string' || !SHA256.test(file.sha256)) {
      fail('invalid_artifact', `${label} file '${file.path}' has an invalid sha256`);
    }
    if (typeof file.content !== 'string') {
      fail('invalid_artifact', `${label} file '${file.path}' is not valid base64`);
    }
    if ('executable' in file && typeof file.executable !== 'boolean') {
      fail('invalid_artifact', `${label} file '${file.path}' executable flag must be boolean`);
    }
    const content = Buffer.from(file.content, 'base64');
    if (content.toString('base64') !== file.content) {
      fail('invalid_artifact', `${label} file '${file.path}' is not valid canonical base64`);
    }
    const digest = createHash('sha256').update(content).digest('hex');
    if (digest !== file.sha256) {
      fail('artifact_hash_mismatch', `${label} file '${file.path}' does not match its declared sha256`);
    }
    totalBytes += content.length;
    if (totalBytes > MAX_FILES_BYTES) fail('invalid_artifact', `${label} exceeds the 512 MiB decoded file limit`);
  }
  if (!paths.has(descriptor.frontend)) {
    fail('invalid_artifact', `${label} is missing its frontend file '${descriptor.frontend}'`);
  }
  for (const style of styles) {
    if (!paths.has(style)) fail('invalid_artifact', `${label} is missing its style file '${style}'`);
  }
  if (backend !== undefined) {
    const binaryPath = target.startsWith('windows-')
      ? `bin/${backend.binary}.exe`
      : `bin/${backend.binary}`;
    if (!paths.has(binaryPath)) {
      fail('invalid_artifact', `${label} is missing its backend executable '${binaryPath}'`);
    }
  }

  return {
    pluginId: descriptor.pluginId,
    version,
    sdkVersion,
    dependencies: [...dependencies],
    target: target ?? 'any'
  };
}

async function readExistingCatalog(catalogPath) {
  let text;
  try {
    text = await readFile(catalogPath, 'utf8');
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return { schemaVersion: CATALOG_SCHEMA_VERSION, plugins: [] };
    }
    fail('catalog_unreadable', `Cannot read catalog ${catalogPath}: ${messageOf(error)}`);
  }
  if (Buffer.byteLength(text, 'utf8') > MAX_CATALOG_BYTES) {
    fail('catalog_too_large', `Catalog ${catalogPath} exceeds the 1 MiB limit`);
  }
  let catalog;
  try {
    catalog = JSON.parse(text);
  } catch {
    fail('invalid_catalog', `Catalog ${catalogPath} is not valid JSON`);
  }
  validateCatalog(catalog);
  return catalog;
}

async function writeCatalogAtomically(catalogPath, catalog) {
  const text = `${JSON.stringify(catalog, null, 2)}\n`;
  if (Buffer.byteLength(text, 'utf8') > MAX_CATALOG_BYTES) {
    fail('catalog_too_large', `Generated catalog ${catalogPath} exceeds the 1 MiB limit`);
  }
  await mkdir(dirname(catalogPath), { recursive: true });
  const temporaryPath = `${catalogPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(temporaryPath, text, 'utf8');
    await rename(temporaryPath, catalogPath);
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => undefined);
    fail('catalog_write_failed', `Cannot write catalog ${catalogPath}: ${messageOf(error)}`);
  }
}

/**
 * Publish one plugin version into a catalog. Every input is read and validated
 * before the catalog is written; the write itself is an atomic rename.
 */
export async function publishPlugin(options) {
  if (!isRecord(options)) fail('usage', 'publishPlugin requires an options object');
  if (typeof options.catalogPath !== 'string' || options.catalogPath.trim().length === 0) {
    fail('usage', 'A catalog output path is required');
  }
  const catalogPath = resolve(options.catalogPath);
  const tag = requireTag(options.tag);
  const name = requireText(options.name, 'invalid_name', '--name', MAX_NAME_LENGTH);
  const description = requireText(options.description, 'invalid_description', '--description', MAX_DESCRIPTION_LENGTH);
  const explicitRepository = options.repository === undefined
    ? undefined
    : requireRepository(options.repository, 'invalid_repository', '--repository');
  const explicitVisibility = options.visibility === undefined
    ? undefined
    : requireVisibility(options.visibility, 'invalid_visibility', '--visibility');
  if (!Array.isArray(options.artifactPaths) || options.artifactPaths.length === 0
    || options.artifactPaths.some((artifactPath) => typeof artifactPath !== 'string' || artifactPath.length === 0)) {
    fail('usage', 'At least one .medot-template artifact path is required');
  }

  const artifactPaths = options.artifactPaths.map((artifactPath) => resolve(artifactPath));
  const seenPaths = new Set();
  for (const artifactPath of artifactPaths) {
    const key = process.platform === 'win32' ? artifactPath.toLowerCase() : artifactPath;
    if (seenPaths.has(key)) fail('duplicate_artifact', `Artifact path was passed more than once: ${artifactPath}`);
    seenPaths.add(key);
  }

  const parsedArtifacts = [];
  const assetNames = new Set();
  for (const artifactPath of artifactPaths) {
    let bytes;
    try {
      bytes = await readFile(artifactPath);
    } catch (error) {
      fail('artifact_unreadable', `Cannot read artifact ${artifactPath}: ${messageOf(error)}`);
    }
    const parsed = validateArtifact(bytes, artifactPath);
    const fileName = basename(artifactPath);
    if (!fileName || fileName === '.' || fileName === '..') {
      fail('invalid_artifact', `Artifact path has no usable file name: ${artifactPath}`);
    }
    if (assetNames.has(fileName)) {
      fail('duplicate_asset_name', `Two artifacts use the release asset name '${fileName}'`);
    }
    assetNames.add(fileName);
    parsedArtifacts.push({ ...parsed, bytes, fileName });
  }

  const first = parsedArtifacts[0];
  for (const artifact of parsedArtifacts.slice(1)) {
    if (artifact.pluginId !== first.pluginId) {
      fail('inconsistent_plugin', `Artifacts must share one pluginId; saw '${first.pluginId}' and '${artifact.pluginId}'`);
    }
    if (artifact.version !== first.version) {
      fail('inconsistent_version', `Artifacts must share one packageVersion; saw '${first.version}' and '${artifact.version}'`);
    }
    if (artifact.sdkVersion !== first.sdkVersion) {
      fail('inconsistent_sdk', `Artifacts must share one sdkVersion; saw ${first.sdkVersion} and ${artifact.sdkVersion}`);
    }
    if (!sameStringSet(artifact.dependencies, first.dependencies)) {
      fail('inconsistent_dependencies', `Artifacts for '${first.pluginId}' must share the same dependencies`);
    }
  }

  const catalog = await readExistingCatalog(catalogPath);
  const existing = catalog.plugins.find((plugin) => plugin.pluginId === first.pluginId);
  const existingRepository = existing?.repository ?? DEFAULT_RELEASE_REPOSITORY;
  const effectiveRepository = explicitRepository === undefined
    || (existing !== undefined && sameRepository(explicitRepository, existingRepository))
    ? existingRepository
    : explicitRepository;
  const repositoryChanged = existing !== undefined
    && explicitRepository !== undefined
    && !sameRepository(explicitRepository, existingRepository);
  const effectiveVisibility = explicitVisibility ?? existing?.visibility ?? 'public';
  const base = releaseBase(effectiveRepository);

  const targets = new Set();
  const artifacts = parsedArtifacts.map((artifact) => {
    if (targets.has(artifact.target)) {
      fail('duplicate_target', `Plugin '${first.pluginId}' has more than one artifact for target '${artifact.target}'`);
    }
    targets.add(artifact.target);
    return {
      target: artifact.target,
      url: `${base}/${encodeURIComponent(tag)}/${encodeURIComponent(artifact.fileName)}`,
      size: artifact.bytes.length,
      sha256: createHash('sha256').update(artifact.bytes).digest('hex')
    };
  }).sort(artifactOrder);

  let mergedPlugin;

  if (existing === undefined) {
    const knownIds = new Set(catalog.plugins.map((plugin) => plugin.pluginId));
    for (const dependency of first.dependencies) {
      if (!knownIds.has(dependency)) {
        fail('missing_dependency', `Plugin '${first.pluginId}' depends on '${dependency}', which is not in the catalog; publish dependencies first`);
      }
    }
    mergedPlugin = {
      pluginId: first.pluginId,
      name,
      description,
      version: first.version,
      sdkVersion: first.sdkVersion,
      dependencies: [...first.dependencies],
      ...pluginSourceMetadata(existing, effectiveRepository, effectiveVisibility),
      artifacts
    };
  } else {
    const comparison = compareVersions(requireVersion(first.version, 'invalid_version', 'version'), requireVersion(existing.version, 'invalid_catalog', 'catalog version'));
    if (comparison < 0) {
      fail('version_regression', `Plugin '${first.pluginId}' is already at ${existing.version}; refusing to replace it with ${first.version}`);
    }
    if (comparison === 0) {
      if (first.sdkVersion !== existing.sdkVersion) {
        fail('inconsistent_sdk', `Plugin '${first.pluginId}@${first.version}' already exists with sdkVersion ${existing.sdkVersion}`);
      }
      if (!sameStringSet(first.dependencies, existing.dependencies)) {
        fail('inconsistent_dependencies', `Plugin '${first.pluginId}@${first.version}' already exists with different dependencies; bump the version`);
      }
      if (repositoryChanged && explicitVisibility !== undefined && explicitVisibility !== (existing.visibility ?? 'public')) {
        fail('visibility_changed', `Plugin '${first.pluginId}@${first.version}' cannot change visibility while moving repositories; bump the version for a permission change`);
      }
      const existingArtifacts = new Map(existing.artifacts.map((artifact) => [artifact.target, artifact]));
      if (repositoryChanged) {
        for (const target of existingArtifacts.keys()) {
          if (!targets.has(target)) {
            fail('incomplete_migration', `Plugin '${first.pluginId}@${first.version}' is moving to '${effectiveRepository}'; supply every existing target (missing '${target}') with unchanged bytes`);
          }
        }
        for (const artifact of artifacts) {
          const published = existingArtifacts.get(artifact.target);
          if (published !== undefined && (published.sha256 !== artifact.sha256 || published.size !== artifact.size)) {
            fail('artifact_changed', `Plugin '${first.pluginId}@${first.version}' cannot change bytes while moving to '${effectiveRepository}'; bump the version`);
          }
          existingArtifacts.set(artifact.target, artifact);
        }
      } else {
        for (const artifact of artifacts) {
          const published = existingArtifacts.get(artifact.target);
          if (published === undefined) {
            existingArtifacts.set(artifact.target, artifact);
          } else if (published.sha256 !== artifact.sha256 || published.size !== artifact.size || published.url !== artifact.url) {
            fail('artifact_changed', `Plugin '${first.pluginId}@${first.version}' already has a different artifact for target '${artifact.target}'; bump the version`);
          }
        }
      }
      mergedPlugin = {
        pluginId: existing.pluginId,
        name,
        description,
        version: existing.version,
        sdkVersion: existing.sdkVersion,
        dependencies: [...existing.dependencies],
        ...pluginSourceMetadata(existing, effectiveRepository, effectiveVisibility),
        artifacts: [...existingArtifacts.values()].map(normalizeArtifact).sort(artifactOrder)
      };
    } else {
      const knownIds = new Set(catalog.plugins.map((plugin) => plugin.pluginId));
      for (const dependency of first.dependencies) {
        if (!knownIds.has(dependency)) {
          fail('missing_dependency', `Plugin '${first.pluginId}' depends on '${dependency}', which is not in the catalog; publish dependencies first`);
        }
      }
      mergedPlugin = {
        pluginId: first.pluginId,
        name,
        description,
        version: first.version,
        sdkVersion: first.sdkVersion,
        dependencies: [...first.dependencies],
        ...pluginSourceMetadata(existing, effectiveRepository, effectiveVisibility),
        artifacts
      };
    }
  }

  const plugins = catalog.plugins
    .filter((plugin) => plugin.pluginId !== first.pluginId)
    .map(normalizePlugin);
  plugins.push(normalizePlugin(mergedPlugin));
  plugins.sort((left, right) => left.pluginId.localeCompare(right.pluginId));
  const nextCatalog = { schemaVersion: CATALOG_SCHEMA_VERSION, plugins };
  validateCatalog(nextCatalog);
  await writeCatalogAtomically(catalogPath, nextCatalog);
  return nextCatalog;
}

function usage() {
  return [
    'Usage: node scripts/plugins/catalog.mjs --catalog <catalog.json> --tag <release-tag>',
    '         --name <name> --description <text> [--repository <owner/repo>]',
    '         [--visibility <public|private>] <artifact.medot-template> [...more]',
    '',
    'Publishes one plugin version into the official catalog. All artifacts must share',
    'pluginId, packageVersion, sdkVersion, and dependencies; each artifact adds one',
    'platform target. The catalog is written only after every input validates.',
    '',
    'Options:',
    '  --catalog <path>      Catalog file to create or merge (required)',
    '  --tag <tag>           GitHub release tag that hosts the uploaded assets (required)',
    '  --name <text>         Human-readable plugin name (required)',
    '  --description <text>  Human-readable plugin description (required)',
    '  --repository <repo>   GitHub owner/repo hosting the release assets',
    `                        (default: ${DEFAULT_RELEASE_REPOSITORY})`,
    '  --visibility <value>  Release repository visibility: public or private (default: public)',
    '  --help                Show this help',
    '',
    `Default download base: ${DEFAULT_RELEASE_BASE}/<tag>/<file>`
  ].join('\n');
}

function parseArguments(argv) {
  const options = { artifactPaths: [], help: false };
  const properties = new Map([
    ['catalog', 'catalogPath'],
    ['tag', 'tag'],
    ['name', 'name'],
    ['description', 'description'],
    ['repository', 'repository'],
    ['visibility', 'visibility']
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--help' || argument === '-h') {
      options.help = true;
      continue;
    }
    if (!argument.startsWith('--')) {
      options.artifactPaths.push(argument);
      continue;
    }
    const equals = argument.indexOf('=');
    const key = equals === -1 ? argument.slice(2) : argument.slice(2, equals);
    const property = properties.get(key);
    if (property === undefined) fail('usage', `Unknown option --${key}`);
    let value;
    if (equals !== -1) {
      value = argument.slice(equals + 1);
    } else {
      value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) fail('usage', `Missing value for --${key}`);
      index += 1;
    }
    options[property] = value;
  }
  return options;
}

async function main(argv) {
  const options = parseArguments(argv);
  if (options.help) {
    console.log(usage());
    return;
  }
  if (options.catalogPath === undefined) fail('usage', '--catalog is required');
  if (options.tag === undefined) fail('usage', '--tag is required');
  if (options.name === undefined) fail('usage', '--name is required');
  if (options.description === undefined) fail('usage', '--description is required');
  if (options.artifactPaths.length === 0) fail('usage', 'At least one .medot-template artifact is required');

  const catalog = await publishPlugin(options);
  const firstAssetSuffix = `/${encodeURIComponent(options.tag)}/${encodeURIComponent(basename(options.artifactPaths[0]))}`;
  const plugin = catalog.plugins.find((candidate) => candidate.artifacts.some((artifact) => artifact.url.endsWith(firstAssetSuffix)));
  console.log(`Wrote ${catalog.plugins.length} plugin(s) to ${resolve(options.catalogPath)}`);
  if (plugin !== undefined) {
    console.log(`Published ${plugin.pluginId}@${plugin.version} in ${plugin.repository ?? DEFAULT_RELEASE_REPOSITORY} (${plugin.visibility ?? 'public'}) with ${plugin.artifacts.length} artifact(s)`);
    for (const artifact of plugin.artifacts) {
      console.log(`  ${artifact.target} ${artifact.size} ${artifact.sha256} ${artifact.url}`);
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    if (error instanceof CatalogError) {
      console.error(`catalog: ${error.message}`);
    } else {
      console.error(error);
    }
    process.exitCode = 1;
  });
}
