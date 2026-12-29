import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { delimiter, isAbsolute, relative, resolve, sep } from 'node:path';
import type { Plugin } from 'vite';
import { parsePackageComposition } from './src/plugins/runtime/composition.ts';
import type { PackageComposition } from './src/plugins/runtime/composition.ts';
import type { PackageOfflineReaderDeclaration } from './src/plugins/runtime/types.ts';

const DESCRIPTOR_FILE_NAME = 'medot-template.json';
export const PLUGIN_PATHS_ENV_VAR = 'MEDOT_PLUGIN_PATHS';

// Source checkouts outside this repository have no host node_modules in their
// resolution path. Dedupe resolves these from the editor root and, just as
// importantly, keeps one Vue/Pinia instance shared with the host application.
const HOST_SINGLETON_PACKAGES = [
  'vue',
  'pinia',
  'vue-i18n',
  '@tauri-apps/api',
  '@tauri-apps/plugin-fs',
  '@tauri-apps/plugin-dialog'
];

export interface TemplatePackageDescriptor {
  readonly version: 1;
  readonly pluginId: string;
  readonly templateIds: readonly string[];
  readonly frontend: string;
  readonly dependencies?: readonly string[];
  readonly composition?: PackageComposition;
  readonly offlineReaders?: readonly PackageOfflineReaderDeclaration[];
  readonly backend?: { readonly binary: string };
  readonly resources?: readonly string[];
}

// Resource entries become package paths, so they follow the installer's path
// contract: forward-slash relative segments only, with no traversal or
// absolute forms. The Rust installer applies the same rule to packed files.
function isSafeResourcePath(value: string): boolean {
  if (!value || value.includes('\\') || value.includes(':') || value.includes('\0')) return false;
  return value.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

function parsePackageOfflineReaders(value: unknown, path: string): PackageOfflineReaderDeclaration[] {
  if (!Array.isArray(value)) throw new Error(`Invalid offlineReaders: ${path}`);
  const seen = new Set<string>();
  const keys = new Set(['readerId', 'readerContractMajor', 'kinds', 'dataFormatVersions', 'readerEntry']);
  // Match the native descriptor's identifier/version grammar and the host's list bounds.
  const readerIdPattern = /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,127}$/u;
  const formatPattern = /^[a-zA-Z0-9_+-][a-zA-Z0-9_.+-]{0,127}$/u;
  const isSupportList = (items: unknown, pattern: RegExp): items is string[] => Array.isArray(items) && items.length > 0
    && items.length <= 256 && Array.from(items).every((item: unknown) => typeof item === 'string' && pattern.test(item))
    && new Set(items).size === items.length;
  return Array.from(value, (entry: unknown, index) => {
    const location = `${path}.offlineReaders[${index}]`;
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)
      || Object.keys(entry).some((key) => !keys.has(key))
      || !('readerId' in entry) || typeof entry.readerId !== 'string' || !readerIdPattern.test(entry.readerId)
      || !('readerContractMajor' in entry) || entry.readerContractMajor !== 1
      || !('kinds' in entry) || !isSupportList(entry.kinds, readerIdPattern)
      || !('dataFormatVersions' in entry) || !isSupportList(entry.dataFormatVersions, formatPattern)
      || !('readerEntry' in entry) || typeof entry.readerEntry !== 'string' || !isSafeResourcePath(entry.readerEntry)
      || /[<>"|?*#]/u.test(entry.readerEntry) || Array.from(entry.readerEntry).some((char) => char.charCodeAt(0) < 32)
      || entry.readerEntry.split('/').some((part) => /[. ]$/u.test(part))) {
      throw new Error(`Invalid offline reader declaration: ${location}`);
    }
    const { readerId, readerContractMajor, kinds, dataFormatVersions, readerEntry } = entry;
    if (seen.has(readerId)) throw new Error(`Duplicate offline reader ID ${JSON.stringify(readerId)}: ${location}`);
    seen.add(readerId);
    return { readerId, readerContractMajor, kinds, dataFormatVersions, readerEntry };
  });
}

export interface SourceTemplatePackage {
  readonly descriptor: TemplatePackageDescriptor;
  readonly entry: string;
}

export function parseDescriptor(value: unknown, path: string): TemplatePackageDescriptor {
  if (typeof value !== 'object' || value === null || !('version' in value)
    || value.version !== 1 || !('pluginId' in value) || typeof value.pluginId !== 'string'
    || !value.pluginId.trim() || !('frontend' in value) || typeof value.frontend !== 'string'
    || !value.frontend.trim()
    || !('templateIds' in value) || !Array.isArray(value.templateIds)
    || !value.templateIds.every((id: unknown) => typeof id === 'string' && id.trim().length > 0)) {
    throw new Error(`Invalid template package descriptor: ${path}`);
  }
  if ('backend' in value && (typeof value.backend !== 'object' || value.backend === null
    || !('binary' in value.backend) || typeof value.backend.binary !== 'string'
    || !/^[a-zA-Z0-9_-]+$/u.test(value.backend.binary))) {
    throw new Error(`Invalid template backend descriptor: ${path}`);
  }
  if ('dependencies' in value && (!Array.isArray(value.dependencies)
    || !value.dependencies.every((id: unknown) => typeof id === 'string' && id.trim().length > 0 && id !== value.pluginId)
    || new Set(value.dependencies).size !== value.dependencies.length)) {
    throw new Error(`Invalid plugin dependencies: ${path}`);
  }
  if ('resources' in value && (!Array.isArray(value.resources)
    || !value.resources.every((resource: unknown) => typeof resource === 'string' && isSafeResourcePath(resource))
    || new Set(value.resources).size !== value.resources.length)) {
    throw new Error(`Invalid template resources: ${path}`);
  }
  const composition = 'composition' in value ? parsePackageComposition(value.composition, `${path}.composition`) : undefined;
  if (composition?.extends) {
    if (composition.extends.pluginId === value.pluginId) {
      throw new Error(`Invalid template composition extends (self-reference): ${path}`);
    }
    if (value.templateIds.includes(composition.extends.templateId)) {
      throw new Error(`Invalid template composition extends (templateId matches own templateIds): ${path}`);
    }
  }
  if (composition?.mixins?.includes(value.pluginId)) {
    throw new Error(`Invalid template composition mixins (self-reference): ${path}`);
  }
  return {
    version: 1,
    pluginId: value.pluginId,
    templateIds: value.templateIds,
    frontend: value.frontend,
    ...(composition ? { composition } : {}),
    ...('offlineReaders' in value ? { offlineReaders: parsePackageOfflineReaders(value.offlineReaders, path) } : {}),
    ...('dependencies' in value && Array.isArray(value.dependencies) ? { dependencies: value.dependencies } : {}),
    ...('backend' in value && typeof value.backend === 'object' && value.backend !== null
      && 'binary' in value.backend && typeof value.backend.binary === 'string'
      ? { backend: { binary: value.backend.binary } } : {}),
    ...('resources' in value && Array.isArray(value.resources) ? { resources: value.resources } : {})
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

class LocalPluginPathError extends Error {
  cause: unknown;

  constructor(message: string, cause: unknown) {
    super(message);
    this.name = 'LocalPluginPathError';
    this.cause = cause;
  }
}

function splitPluginPaths(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw.split(delimiter).map((entry) => entry.trim()).filter(Boolean);
}

function selectionDisablesPackages(selection: string | undefined): boolean {
  return (selection ?? process.env.MEDOT_TEMPLATE_PACKAGES)?.trim().toLowerCase() === 'none';
}

/**
 * Resolve one `MEDOT_PLUGIN_PATHS` entry. The value must be the package
 * directory itself (the one holding `medot-template.json`), not a repository
 * root; debug checkouts are canonicalized so Vite sees a stable source path.
 */
function resolveExternalPackageRoot(requested: string): string {
  const candidate = resolve(requested);
  let stats;
  try {
    stats = statSync(candidate);
  } catch (error) {
    throw new LocalPluginPathError(
      `Invalid ${PLUGIN_PATHS_ENV_VAR} entry "${requested}": ${errorMessage(error)}. `
      + `Pass exact template package directories containing ${DESCRIPTOR_FILE_NAME}, separated by "${delimiter}".`,
      error
    );
  }
  if (!stats.isDirectory()) {
    throw new Error(
      `Invalid ${PLUGIN_PATHS_ENV_VAR} entry "${requested}": not a directory. `
      + `Pass exact template package directories containing ${DESCRIPTOR_FILE_NAME}, separated by "${delimiter}".`
    );
  }
  const packageRoot = realpathSync(candidate);
  const descriptorPath = resolve(packageRoot, DESCRIPTOR_FILE_NAME);
  if (!existsSync(descriptorPath)) {
    throw new Error(
      `Invalid ${PLUGIN_PATHS_ENV_VAR} entry "${requested}": missing ${descriptorPath}. `
      + 'Point at the package directory itself, not its parent or repository root.'
    );
  }
  return packageRoot;
}

function resolvePackageEntry(
  packageRoot: string,
  descriptor: TemplatePackageDescriptor,
  descriptorPath: string
): string {
  const declared = resolve(packageRoot, descriptor.frontend);
  let entry: string;
  try {
    entry = realpathSync(declared);
  } catch (error) {
    throw new LocalPluginPathError(
      `Template frontend must exist inside its package: ${descriptorPath} `
      + `(${descriptor.frontend}): ${errorMessage(error)}`,
      error
    );
  }
  const entryRelative = relative(packageRoot, entry);
  if (entryRelative === '' || isAbsolute(entryRelative)
    || entryRelative === '..' || entryRelative.startsWith(`..${sep}`)) {
    throw new Error(
      `Template frontend must resolve inside its package; symlinks may not escape: ${descriptorPath} `
      + `(${descriptor.frontend} -> ${entry})`
    );
  }
  if (!statSync(entry).isFile()) {
    throw new Error(`Template frontend must be a file: ${descriptorPath} (${descriptor.frontend})`);
  }
  return entry;
}

function stripQuery(file: string): string {
  const query = file.search(/[?#]/u);
  return query === -1 ? file : file.slice(0, query);
}

function isInside(directory: string, file: string): boolean {
  const child = relative(directory, file);
  return child === '' || (!isAbsolute(child) && child !== '..' && !child.startsWith(`..${sep}`));
}

function isBareImport(source: string): boolean {
  return !source.startsWith('.') && !source.startsWith('/') && !source.startsWith('\\')
    && !source.startsWith('\0') && !isAbsolute(source) && !source.includes('://')
    && !/^[a-zA-Z][a-zA-Z\d+.-]*:/u.test(source);
}

export function discoverTemplatePackages(
  root: string,
  selection = process.env.MEDOT_TEMPLATE_PACKAGES,
  pluginPaths = process.env.MEDOT_PLUGIN_PATHS
): SourceTemplatePackage[] {
  const selected = selection?.trim();
  if (selected?.toLowerCase() === 'none') return [];
  const allowed = new Set(selected?.split(',').map((id) => id.trim()).filter(Boolean) ?? []);
  const packages: SourceTemplatePackage[] = [];
  const ids = new Set<string>();
  const explicitIds = new Set<string>();
  const templates = new Set<string>();

  const acceptPackage = (
    packageRoot: string,
    descriptor: TemplatePackageDescriptor,
    descriptorPath: string
  ): SourceTemplatePackage => {
    const entry = resolvePackageEntry(packageRoot, descriptor, descriptorPath);
    if (ids.has(descriptor.pluginId)) {
      throw new Error(`Duplicate template plugin: ${descriptor.pluginId} (${descriptorPath})`);
    }
    for (const id of descriptor.templateIds) {
      if (templates.has(id)) {
        throw new Error(`Duplicate project template: ${id} (${descriptorPath})`);
      }
      templates.add(id);
    }
    ids.add(descriptor.pluginId);
    const sourcePackage = { descriptor, entry };
    packages.push(sourcePackage);
    return sourcePackage;
  };

  // Explicit local checkouts come first so they deliberately replace the same
  // pluginId discovered under vendor/ while debugging. Two explicit entries
  // claiming one identity or template remain an error.
  for (const requested of splitPluginPaths(pluginPaths)) {
    const packageRoot = resolveExternalPackageRoot(requested);
    const descriptorPath = resolve(packageRoot, DESCRIPTOR_FILE_NAME);
    const descriptor = parseDescriptor(JSON.parse(readFileSync(descriptorPath, 'utf8')), descriptorPath);
    if (allowed.size > 0 && !allowed.has(descriptor.pluginId)) continue;
    const sourcePackage = acceptPackage(packageRoot, descriptor, descriptorPath);
    explicitIds.add(sourcePackage.descriptor.pluginId);
  }

  const vendor = resolve(root, 'vendor');
  if (!existsSync(vendor)) return packages;
  for (const directory of readdirSync(vendor).sort()) {
    let packageRoot: string;
    try {
      packageRoot = realpathSync(resolve(vendor, directory));
    } catch {
      // Broken links and unreadable entries are not packages; the previous
      // existence check skipped them just the same.
      continue;
    }
    const descriptorPath = resolve(packageRoot, DESCRIPTOR_FILE_NAME);
    if (!existsSync(descriptorPath)) continue;
    const descriptor = parseDescriptor(JSON.parse(readFileSync(descriptorPath, 'utf8')), descriptorPath);
    if (allowed.size > 0 && !allowed.has(descriptor.pluginId)) continue;
    if (explicitIds.has(descriptor.pluginId)) continue;
    acceptPackage(packageRoot, descriptor, descriptorPath);
  }
  return packages;
}

export function templatePackagesPlugin(
  root: string,
  selection?: string,
  pluginPaths = process.env.MEDOT_PLUGIN_PATHS
): Plugin {
  const virtualId = 'virtual:medot-template-packages';
  const resolvedId = `\0${virtualId}`;
  const externalPackageRoots = (): string[] => {
    if (selectionDisablesPackages(selection)) return [];
    return splitPluginPaths(pluginPaths).map(resolveExternalPackageRoot);
  };
  return {
    name: 'medot-template-packages',
    config() {
      const external = externalPackageRoots();
      if (external.length === 0) return undefined;
      // The host root stays allowed so `@core` and src imports keep working;
      // external package roots are added explicitly for their source modules.
      return {
        server: { fs: { allow: [root, ...external] } },
        resolve: { dedupe: HOST_SINGLETON_PACKAGES }
      };
    },
    configureServer(server) {
      const external = externalPackageRoots();
      // Only the project root is watched by default; external source modules
      // would otherwise load once and never receive an HMR update.
      if (external.length > 0) server.watcher.add(external);
    },
    async resolveId(id, importer) {
      if (id === virtualId) return resolvedId;
      if (!importer || !isBareImport(id)) return undefined;
      const external = externalPackageRoots();
      const cleanImporter = stripQuery(importer);
      let importerPath = cleanImporter;
      try {
        importerPath = realpathSync(cleanImporter);
      } catch {
        // Virtual importers are not files; only external package files get the
        // host dependency fallback.
      }
      if (!external.some((packageRoot) => isInside(packageRoot, importerPath))) return undefined;
      // Prefer a dependency installed in the checkout, then fall back to the
      // editor's node_modules so a checkout outside this repository can import
      // host packages that are not in the singleton dedupe list.
      const local = await this.resolve(id, importer, { skipSelf: true });
      if (local) return local;
      const host = await this.resolve(id, resolve(root, 'index.html'), { skipSelf: true });
      return host ?? undefined;
    },
    load(id) {
      if (id !== resolvedId) return undefined;
      const packages = discoverTemplatePackages(root, selection, pluginPaths);
      const imports = packages.map((entry, index) =>
        `import register${index} from ${JSON.stringify(entry.entry.replace(/\\/gu, '/'))};`);
      const entries = packages.map((entry, index) =>
        `{ descriptor: ${JSON.stringify(entry.descriptor)}, register: register${index} }`);
      return `${imports.join('\n')}\nexport const templatePackages = [${entries.join(',')}];`;
    }
  };
}
