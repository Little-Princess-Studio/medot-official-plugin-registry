import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, copyFile, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, type Plugin } from 'vite';
import vue from '@vitejs/plugin-vue';
import ts from 'typescript';
import { parseDescriptor } from './templatePackages.ts';
import type { PackageOfflineReaderDeclaration } from './src/plugins/runtime/types.ts';
import { TEMPLATE_SDK_MODULE_IDS, TEMPLATE_SDK_VERSION } from './src/plugins/runtime/sdkModuleIds.ts';

export class TemplateBuildError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TemplateBuildError';
  }
}

interface PackageFile {
  readonly path: string;
  readonly sha256: string;
  readonly content: string;
  readonly executable?: boolean;
}

export interface PackageBuildOptions {
  readonly source: string;
  readonly output: string;
  readonly backendDirectory?: string;
}

export function sharedSdkPlugin(ids: ReadonlySet<string>, source: string, dependencies: readonly string[]): Plugin {
  return {
    name: 'medot-template-sdk',
    enforce: 'pre',
    async resolveId(id) {
      if (ids.has(id)) return { id, external: true };
      if (id.startsWith('@core/')) {
        throw new TemplateBuildError(`Module is not part of template SDK 1: ${id}`);
      }
      if (id.startsWith('@medot/')) {
        const parts = id.split('/');
        const packageName = parts.slice(0, 2).join('/');
        const exportName = parts.length === 2 ? '.' : `./${parts.slice(2).join('/')}`;
        const parent = dirname(source);
        for (const entry of await readdir(parent, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;
          const directory = join(parent, entry.name);
          if (!existsSync(join(directory, 'package.json'))) continue;
          const metadata: unknown = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
          if (typeof metadata !== 'object' || metadata === null || !('name' in metadata) || metadata.name !== packageName) continue;
          if (existsSync(join(directory, 'medot-template.json'))) {
            const dependency = parseDescriptor(JSON.parse(await readFile(join(directory, 'medot-template.json'), 'utf8')), directory);
            if (!dependencies.includes(dependency.pluginId)) throw new TemplateBuildError(`Package import requires declared dependency: ${dependency.pluginId}`);
          } else {
            const consumer: unknown = JSON.parse(await readFile(join(source, 'package.json'), 'utf8'));
            if (typeof consumer !== 'object' || consumer === null || !('dependencies' in consumer)
              || typeof consumer.dependencies !== 'object' || consumer.dependencies === null
              || !Object.prototype.hasOwnProperty.call(consumer.dependencies, packageName)) throw new TemplateBuildError(`Source library import requires declared package dependency: ${packageName}`);
          }
          if (!('exports' in metadata) || typeof metadata.exports !== 'object' || metadata.exports === null) throw new TemplateBuildError(`Package has no exports: ${packageName}`);
          const target: unknown = Reflect.get(metadata.exports, exportName);
          if (typeof target !== 'string' || !target.startsWith('./') || target.split('/').includes('..')) throw new TemplateBuildError(`Package export is invalid: ${id}`);
          return resolve(directory, target);
        }
        throw new TemplateBuildError(`Declared source package is missing beside ${source}: ${packageName}`);
      }
      return undefined;
    }
  };
}

async function collectFiles(root: string, directory = root): Promise<PackageFile[]> {
  const files: PackageFile[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink()) throw new TemplateBuildError(`Package must not contain symlinks: ${path}`);
    if (entry.isDirectory()) files.push(...await collectFiles(root, path));
    else if (entry.isFile()) {
      const bytes = await readFile(path);
      files.push({
        path: relative(root, path).replace(/\\/g, '/'),
        sha256: createHash('sha256').update(bytes).digest('hex'),
        content: bytes.toString('base64'),
        ...((await stat(path)).mode & 0o111 || fileNameIsExecutable(path) ? { executable: true } : {})
      });
    }
  }
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

function fileNameIsExecutable(path: string): boolean {
  return process.platform === 'win32' && path.toLowerCase().endsWith('.exe');
}

/**
 * Copy one declared resource directory into staging under the same relative
 * path. Every entry is inspected before it is followed, so a symlink at any
 * depth is rejected instead of silently pulling files from outside the
 * package. Bytes and Unix executable bits are preserved; the final
 * `collectFiles` pass hashes the staged result like any other package file.
 */
async function copyResourceDirectory(source: string, resource: string, staging: string): Promise<void> {
  const from = join(source, resource);
  const to = join(staging, resource);
  let rootStats;
  try {
    rootStats = await lstat(from);
  } catch (error) {
    throw new TemplateBuildError(`Missing template resource directory: ${resource} (${error instanceof Error ? error.message : String(error)})`);
  }
  if (rootStats.isSymbolicLink()) throw new TemplateBuildError(`Template resources must not contain symlinks: ${from}`);
  if (!rootStats.isDirectory()) throw new TemplateBuildError(`Template resource must be a directory: ${resource}`);
  if (existsSync(to)) throw new TemplateBuildError(`Template resource collides with an existing package path: ${resource}`);
  await copyResourceTree(from, to);
}

async function copyResourceTree(from: string, to: string): Promise<void> {
  await mkdir(to, { recursive: true });
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const sourcePath = join(from, entry.name);
    const destination = join(to, entry.name);
    if (entry.isSymbolicLink()) throw new TemplateBuildError(`Template resources must not contain symlinks: ${sourcePath}`);
    if (entry.isDirectory()) {
      await copyResourceTree(sourcePath, destination);
      continue;
    }
    if (!entry.isFile()) throw new TemplateBuildError(`Template resources must contain only files and directories: ${sourcePath}`);
    if (existsSync(destination)) {
      throw new TemplateBuildError(`Template resource collides with an existing package file: ${destination}`);
    }
    await copyFile(sourcePath, destination);
    const mode = (await stat(sourcePath)).mode;
    if (mode & 0o111) await chmod(destination, 0o755);
  }
}

const READER_CODE = /\.(?:[cm]?ts|[m]?js)$/iu;
const READER_HOST_PATH = /(?:^|\/)(?:node_modules|core|ui|components|runtimeSetup(?:\.[^/]*)?)(?:\/|$)/iu;

async function buildOfflineReader(
  roots: { readonly source: string; readonly staging: string; readonly frontend: string },
  reader: PackageOfflineReaderDeclaration,
  index: number
): Promise<PackageOfflineReaderDeclaration> {
  const { source, staging, frontend } = roots;
  const entry = resolve(source, reader.readerEntry);
  const output = `offline-readers/${index}.js`;
  const fail = (message: string): never => {
    throw new TemplateBuildError(`Offline reader ${JSON.stringify(reader.readerId)}: ${message}`);
  };
  if (!/\.[cm]?ts$/iu.test(entry) || /\.d\.[cm]?ts$/iu.test(entry)) fail('readerEntry must be a TypeScript source file');
  const root = await realpath(source);
  const frontendFile = await realpath(resolve(source, frontend));

  function checkPath(file: string): void {
    const child = relative(root, file);
    if (isAbsolute(child) || child === '..' || child.startsWith(`..${sep}`)
      || READER_HOST_PATH.test(child.replace(/\\/gu, '/')) || file === frontendFile || !READER_CODE.test(file)) {
      fail(`forbidden module path ${file}`);
    }
  }

  const isolation: Plugin = {
    name: 'medot-offline-reader',
    enforce: 'pre',
    resolveDynamicImport() {
      return fail('dynamic imports are forbidden');
    },
    async load(id) {
      const file = await realpath(id);
      checkPath(file);
      const code = await readFile(file, 'utf8');
      const ast = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, false);
      // Check original syntax: Vite strips type imports and can turn imports
      // into other constructs (e.g. glob expansion) before Rollup sees them.
      function checkSpecifier(specifier: ts.Node): void {
        if (!ts.isStringLiteral(specifier)) return fail(`forbidden import ${specifier.getText(ast)} in ${file}`);
        const { text } = specifier;
        if (!/^\.\.?\//u.test(text) || /[?#\\:]/u.test(text) || READER_HOST_PATH.test(text)) {
          fail(`forbidden import ${JSON.stringify(text)} in ${file}`);
        }
        const child = relative(root, resolve(dirname(file), text));
        if (isAbsolute(child) || child === '..' || child.startsWith(`..${sep}`)) fail(`forbidden import ${JSON.stringify(text)} outside the package`);
      }
      function visit(node: ts.Node): void {
        if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) fail(`dynamic imports are forbidden in ${file}`);
        if ((ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword) || ts.isImportEqualsDeclaration(node)
          || (ts.isIdentifier(node) && node.text === 'require')) fail(`unsupported module loader syntax in ${file}`);
        if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
          checkSpecifier(node.moduleSpecifier);
        } else if (ts.isImportTypeNode(node)) {
          checkSpecifier(ts.isLiteralTypeNode(node.argument) ? node.argument.literal : node.argument);
        }
        ts.forEachChild(node, visit);
      }
      visit(ast);
      return code;
    },
    generateBundle(_options, bundle) {
      const chunk = bundle[output];
      if (Object.keys(bundle).length !== 1 || chunk?.type !== 'chunk' || !chunk.isEntry
        || chunk.imports.length || chunk.dynamicImports.length || chunk.referencedFiles.length) {
        fail('expected one standalone JavaScript artifact with no external imports or assets');
      }
      if (chunk?.type === 'chunk' && !chunk.exports.includes('read')) fail('readerEntry must have a named read export');
    }
  };

  await build({
    configFile: false,
    root,
    publicDir: false,
    plugins: [isolation],
    build: {
      outDir: staging,
      emptyOutDir: false,
      minify: false,
      lib: { entry: await realpath(entry), name: 'medotOfflineReader', formats: ['iife'], fileName: () => output },
      rollupOptions: { output: { exports: 'named', inlineDynamicImports: true } }
    }
  });
  return { ...reader, readerEntry: output };
}

export async function buildTemplatePackage(options: PackageBuildOptions): Promise<string> {
  // Rust canonical paths use Windows verbatim prefixes; Vite's URL resolver
  // treats their question mark as a query delimiter.
  const sourcePath = process.platform === 'win32' && options.source.startsWith('\\\\?\\')
    ? options.source.startsWith('\\\\?\\UNC\\') ? `\\\\${options.source.slice(8)}` : options.source.slice(4)
    : options.source;
  const source = resolve(sourcePath);
  const descriptor = parseDescriptor(JSON.parse(await readFile(join(source, 'medot-template.json'), 'utf8')), source);
  const metadata: unknown = JSON.parse(await readFile(join(source, 'package.json'), 'utf8'));
  if (typeof metadata !== 'object' || metadata === null || !('version' in metadata) || typeof metadata.version !== 'string') {
    throw new TemplateBuildError('Template package.json must declare a version');
  }
  if ('scripts' in metadata && typeof metadata.scripts === 'object' && metadata.scripts !== null && 'template:prepare' in metadata.scripts) {
    if (typeof metadata.scripts['template:prepare'] !== 'string' || !metadata.scripts['template:prepare'].trim()) {
      throw new TemplateBuildError('Template template:prepare script must be a nonempty command');
    }
    await new Promise<void>((resolvePromise, rejectPromise) => {
      const child = spawn(process.platform === 'win32' ? (process.env.ComSpec ?? 'cmd.exe') : 'npm',
        process.platform === 'win32' ? ['/d', '/s', '/c', 'npm run template:prepare'] : ['run', 'template:prepare'], {
        cwd: source,
        stdio: 'inherit'
      });
      child.on('error', (error) => rejectPromise(new TemplateBuildError(`Template preparation failed: ${error.message}`)));
      child.on('exit', (code, signal) => {
        if (code === 0) resolvePromise();
        else rejectPromise(new TemplateBuildError(`Template preparation failed (${signal ?? `exit ${code}`})`));
      });
    });
  }
  const shared = new Set<string>(TEMPLATE_SDK_MODULE_IDS);
  const staging = await mkdtemp(join(tmpdir(), 'medot-template-build-'));
  try {
    await build({
      configFile: false,
      root: source,
      plugins: [sharedSdkPlugin(shared, source, descriptor.dependencies ?? []), vue()],
      define: { 'process.env.NODE_ENV': JSON.stringify('production') },
      build: {
        outDir: staging,
        emptyOutDir: true,
        minify: false,
        lib: { entry: resolve(source, descriptor.frontend), name: '__MEDOT_TEMPLATE_MODULE__', formats: ['iife'], fileName: () => 'frontend.js', cssFileName: 'frontend' },
        rollupOptions: {
          external: (id) => shared.has(id),
          output: {
            exports: 'named',
            interop: 'esModule',
            globals: (id) => `globalThis.__MEDOT_TEMPLATE_SDK__.modules[${JSON.stringify(id)}]`,
            inlineDynamicImports: true
          }
        }
      }
    });
    const offlineReaders: PackageOfflineReaderDeclaration[] = [];
    for (const [index, reader] of (descriptor.offlineReaders ?? []).entries()) {
      const readerRoot = join(staging, 'offline-readers');
      if (index === 0 && existsSync(readerRoot)) throw new TemplateBuildError('Frontend collides with reserved offline-readers package path');
      offlineReaders.push(await buildOfflineReader({ source, staging, frontend: descriptor.frontend }, reader, index));
    }
    if (descriptor.backend) {
      if (!options.backendDirectory) throw new TemplateBuildError('A backend package requires --backend-dir containing the executable and native libraries');
      const backendDir = resolve(options.backendDirectory);
      const entries = await readdir(backendDir, { withFileTypes: true });
      const binary = descriptor.backend.binary + (process.platform === 'win32' ? '.exe' : '');
      if (!entries.some((entry) => entry.isFile() && entry.name === binary)) throw new TemplateBuildError(`Missing backend executable: ${binary}`);
      await mkdir(join(staging, 'bin'));
      for (const entry of entries) {
        if (!entry.isFile()) throw new TemplateBuildError(`Backend directory must contain only executable and dependency files: ${entry.name}`);
        const destination = join(staging, 'bin', entry.name);
        await copyFile(join(backendDir, entry.name), destination);
        if (entry.name === binary && process.platform !== 'win32') await chmod(destination, 0o755);
      }
    }
    // Collect the generated bundle before resources are staged: `styles`
    // describes template CSS emitted by Vite, never a resource snapshot file.
    const bundled = await collectFiles(staging);
    for (const resource of descriptor.resources ?? []) {
      await copyResourceDirectory(source, resource, staging);
    }
    const files = await collectFiles(staging);
    const packageDescriptor = {
      ...descriptor,
      frontend: 'frontend.js',
      ...(descriptor.offlineReaders === undefined ? {} : { offlineReaders }),
      sdkVersion: TEMPLATE_SDK_VERSION,
      packageVersion: metadata.version,
      styles: bundled.filter((file) => file.path.endsWith('.css')).map((file) => file.path),
      ...(descriptor.backend ? { target: `${process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : process.platform}-${process.arch === 'arm64' ? 'aarch64' : process.arch === 'x64' ? 'x86_64' : process.arch}` } : {})
    };
    const output = resolve(options.output);
    await mkdir(dirname(output), { recursive: true });
    await writeFile(output, JSON.stringify({ formatVersion: 1, descriptor: packageDescriptor, files }));
    return output;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const source = args[0];
  if (!source) throw new TemplateBuildError('Usage: npm run template:pack -- <source-directory> [output.medot-template] [--backend-dir directory]');
  const backendIndex = args.indexOf('--backend-dir');
  const backendDirectory = backendIndex >= 0 ? args[backendIndex + 1] : undefined;
  if (backendIndex >= 0 && !backendDirectory) throw new TemplateBuildError('--backend-dir requires a directory');
  const output = args[1] && !args[1].startsWith('--') ? args[1] : join('template-dist', `${basename(source)}.medot-template`);
  console.log(await buildTemplatePackage({ source, output, ...(backendDirectory ? { backendDirectory } : {}) }));
}
