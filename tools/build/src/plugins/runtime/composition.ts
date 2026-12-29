/** Package metadata is shared by source discovery, installed packages and SDK consumers. */
export interface CapabilityRequirement {
  readonly slotId: string;
  readonly contractId: string;
  readonly contractVersion: string;
  readonly optional: boolean;
}

export interface CapabilityProvider {
  readonly slotId: string;
  readonly contractId: string;
  readonly contractVersion: string;
  readonly dataFormats: readonly string[];
  readonly converters?: readonly { readonly converterId: string; readonly fromFormat: string; readonly toFormat: string }[];
}

export interface CapabilityBinding {
  readonly slotId: string;
  readonly providerPluginId: string;
}

export interface TemplateInheritanceRef {
  readonly pluginId: string;
  readonly templateId: string;
}

export interface PackageComposition {
  readonly kind: 'template' | 'target' | 'feature' | 'shared' | 'mixin';
  readonly forTemplates: readonly string[];
  readonly forTargets: readonly string[];
  readonly requires: readonly CapabilityRequirement[];
  readonly provides: readonly CapabilityProvider[];
  readonly defaults: readonly CapabilityBinding[];
  readonly extends?: TemplateInheritanceRef;
  readonly mixins?: readonly string[];
}

export interface PackagePinSource {
  readonly kind: 'official' | 'github-release';
  readonly repository: string;
  readonly tag?: string;
}

export interface PackagePin {
  readonly pluginId: string;
  readonly packageVersion: string;
  readonly sha256: string;
  readonly platform: string;
  readonly source?: PackagePinSource;
}

export interface ProjectPluginComposition {
  readonly formatVersion: 1;
  readonly template: { readonly pluginId: string; readonly templateId: string };
  readonly target: { readonly pluginId: string; readonly engineId: string } | null;
  readonly packages: readonly PackagePin[];
  readonly bindings: readonly CapabilityBinding[];
  readonly development?: readonly { readonly pluginId: string; readonly relativeSourceRoot: string }[];
}

export class CompositionInputError extends Error {
  readonly path: string;
  readonly reason: string;

  constructor(path: string, reason: string) {
    super(`Invalid plugin composition at ${path}: ${reason}`);
    this.name = 'CompositionInputError';
    this.path = path;
    this.reason = reason;
  }
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new CompositionInputError(path, 'expected object');
  }
  return Object.fromEntries(Object.entries(value));
}

function text(value: unknown, path: string): string {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim()) {
    throw new CompositionInputError(path, 'expected nonempty string without surrounding whitespace');
  }
  return value;
}

function coordinateSegment(value: unknown, path: string): string {
  const result = text(value, path);
  if (result.length > 128 || result === '.' || result === '..' || !/^[a-zA-Z0-9_.+-]+$/.test(result)) {
    throw new CompositionInputError(path, 'invalid package coordinate');
  }
  return result;
}

function items<T>(value: unknown, path: string, parse: (value: unknown, path: string) => T): T[] {
  if (!Array.isArray(value)) throw new CompositionInputError(path, 'expected array');
  return value.map((entry: unknown, index: number) => parse(entry, `${path}[${index}]`));
}

function unique(values: readonly string[], path: string): void {
  if (new Set(values).size !== values.length) throw new CompositionInputError(path, 'duplicate identity');
}

function strings(value: unknown, path: string): string[] {
  const result = items(value, path, text);
  unique(result, path);
  return result;
}

function binding(value: unknown, path: string): CapabilityBinding {
  const entry = record(value, path);
  return { slotId: text(entry.slotId, `${path}.slotId`), providerPluginId: text(entry.providerPluginId, `${path}.providerPluginId`) };
}

export function parsePackageComposition(value: unknown, path = 'composition'): PackageComposition {
  const entry = record(value, path);
  const kind = entry.kind;
  if (kind !== 'template' && kind !== 'target' && kind !== 'feature' && kind !== 'shared' && kind !== 'mixin') {
    throw new CompositionInputError(`${path}.kind`, 'unsupported package kind');
  }
  const extendsRef = entry.extends === undefined ? undefined : (() => {
    if (kind !== 'template') {
      throw new CompositionInputError(`${path}.extends`, 'only template packages may declare extends');
    }
    const base = record(entry.extends, `${path}.extends`);
    return {
      pluginId: coordinateSegment(base.pluginId, `${path}.extends.pluginId`),
      templateId: text(base.templateId, `${path}.extends.templateId`)
    };
  })();
  const mixins = entry.mixins === undefined ? undefined : (() => {
    if (kind !== 'template' && kind !== 'mixin') {
      throw new CompositionInputError(`${path}.mixins`, 'only template or mixin packages may declare mixins');
    }
    const list = items(entry.mixins, `${path}.mixins`, coordinateSegment);
    unique(list, `${path}.mixins`);
    return list;
  })();
  const requires = items(entry.requires, `${path}.requires`, (value, location): CapabilityRequirement => {
    const requirement = record(value, location);
    if (typeof requirement.optional !== 'boolean') throw new CompositionInputError(location, 'optional must be boolean');
    return {
      slotId: text(requirement.slotId, `${location}.slotId`),
      contractId: text(requirement.contractId, `${location}.contractId`),
      contractVersion: text(requirement.contractVersion, `${location}.contractVersion`),
      optional: requirement.optional
    };
  });
  const provides = items(entry.provides, `${path}.provides`, (value, location): CapabilityProvider => {
    const provider = record(value, location);
    return {
      slotId: text(provider.slotId, `${location}.slotId`),
      contractId: text(provider.contractId, `${location}.contractId`),
      contractVersion: text(provider.contractVersion, `${location}.contractVersion`),
      dataFormats: strings(provider.dataFormats, `${location}.dataFormats`),
      ...('converters' in provider ? { converters: items(provider.converters, `${location}.converters`, (value, at) => {
        const converter = record(value, at);
        const fromFormat = text(converter.fromFormat, `${at}.fromFormat`);
        const toFormat = text(converter.toFormat, `${at}.toFormat`);
        if (fromFormat === toFormat) throw new CompositionInputError(at, 'converter formats must differ');
        return { converterId: text(converter.converterId, `${at}.converterId`), fromFormat, toFormat };
      }) } : {})
    };
  });
  const defaults = items(entry.defaults, `${path}.defaults`, binding);
  unique(requires.map((item) => item.slotId), `${path}.requires`);
  unique(provides.map((item) => item.slotId), `${path}.provides`);
  for (const provider of provides) unique((provider.converters ?? []).map((converter) => converter.converterId), `${path}.converters`);
  unique(defaults.map((item) => item.slotId), `${path}.defaults`);
  for (const item of defaults) {
    if (!requires.some((requirement) => requirement.slotId === item.slotId)) {
      throw new CompositionInputError(`${path}.defaults`, `unknown slot ${item.slotId}`);
    }
  }
  return {
    kind,
    forTemplates: strings(entry.forTemplates, `${path}.forTemplates`),
    forTargets: strings(entry.forTargets, `${path}.forTargets`),
    requires,
    provides,
    defaults,
    ...(extendsRef ? { extends: extendsRef } : {}),
    ...(mixins && mixins.length > 0 ? { mixins } : {})
  };
}

export function parseProjectPluginComposition(value: unknown, path = 'pluginComposition'): ProjectPluginComposition {
  const entry = record(value, path);
  if (entry.formatVersion !== 1) throw new CompositionInputError(path, 'unsupported format version');
  const template = record(entry.template, `${path}.template`);
  const target = entry.target === null ? null : record(entry.target, `${path}.target`);
  const packages = items(entry.packages, `${path}.packages`, (value, location): PackagePin => {
    const pin = record(value, location);
    const sha256 = text(pin.sha256, `${location}.sha256`);
    if (!/^[a-f0-9]{64}$/.test(sha256)) throw new CompositionInputError(location, 'expected lowercase SHA-256');
    const source: PackagePinSource | undefined = pin.source === undefined ? undefined : (() => {
      const raw = record(pin.source, `${location}.source`);
      if (raw.kind !== 'official' && raw.kind !== 'github-release') {
        throw new CompositionInputError(`${location}.source.kind`, 'expected official or github-release');
      }
      const kind: 'official' | 'github-release' = raw.kind;
      const repository = text(raw.repository, `${location}.source.repository`);
      if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) {
        throw new CompositionInputError(`${location}.source.repository`, 'expected owner/repo');
      }
      const tag = raw.tag === undefined ? undefined : text(raw.tag, `${location}.source.tag`);
      return { kind, repository, ...(tag !== undefined ? { tag } : {}) };
    })();
    return {
      pluginId: coordinateSegment(pin.pluginId, `${location}.pluginId`),
      packageVersion: coordinateSegment(pin.packageVersion, `${location}.packageVersion`),
      sha256,
      platform: coordinateSegment(pin.platform, `${location}.platform`),
      ...(source !== undefined ? { source } : {})
    };
  });
  const bindings = items(entry.bindings, `${path}.bindings`, binding);
  unique(packages.map((pin) => pin.pluginId), `${path}.packages`);
  unique(bindings.map((item) => item.slotId), `${path}.bindings`);
  const result: ProjectPluginComposition = {
    formatVersion: 1,
    template: { pluginId: text(template.pluginId, `${path}.template.pluginId`), templateId: text(template.templateId, `${path}.template.templateId`) },
    target: target === null ? null : { pluginId: text(target.pluginId, `${path}.target.pluginId`), engineId: text(target.engineId, `${path}.target.engineId`) },
    packages,
    bindings,
    ...('development' in entry ? { development: items(entry.development, `${path}.development`, (value, location) => {
      const source = record(value, location);
      const relativeSourceRoot = text(source.relativeSourceRoot, `${location}.relativeSourceRoot`);
      if (relativeSourceRoot.includes('\\') || relativeSourceRoot.includes(':') || relativeSourceRoot.includes('\0')
        || relativeSourceRoot.split('/').some((segment) => !segment || segment === '.' || segment === '..')) {
        throw new CompositionInputError(location, 'source root must be a safe relative path');
      }
      return { pluginId: text(source.pluginId, `${location}.pluginId`), relativeSourceRoot };
    }) } : {})
  };
  const references = [result.template.pluginId, ...(result.target ? [result.target.pluginId] : []), ...bindings.map((item) => item.providerPluginId), ...(result.development ?? []).map((item) => item.pluginId)];
  for (const id of references) {
    if (!packages.some((pin) => pin.pluginId === id)) throw new CompositionInputError(path, `unlisted package ${id}`);
  }
  unique((result.development ?? []).map((item) => item.pluginId), `${path}.development`);
  return result;
}
