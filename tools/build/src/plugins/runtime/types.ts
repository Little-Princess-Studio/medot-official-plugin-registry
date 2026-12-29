import type { PackageComposition } from './composition.ts';
import type { OfflineReaderDeclaration } from '../../workspace/offlineReaderContract.ts';

/** Package JSON omits the digest; it cannot contain its own archive hash. */
export type PackageOfflineReaderDeclaration = Omit<OfflineReaderDeclaration, 'packageDigest' | 'readerEntry'> & {
  readonly readerEntry: string;
};

export interface RuntimeTemplateDescriptor {
  readonly version: 1;
  readonly pluginId: string;
  readonly templateIds: readonly string[];
  readonly frontend: string;
  readonly dependencies?: readonly string[];
  readonly composition?: PackageComposition;
  readonly offlineReaders?: readonly PackageOfflineReaderDeclaration[];
  readonly sdkVersion: number;
  readonly packageVersion: string;
  readonly styles?: readonly string[];
  readonly backend?: { readonly binary: string };
  readonly target?: string;
}

export interface InstalledTemplatePackage {
  readonly sha256: string;
  readonly descriptor: RuntimeTemplateDescriptor;
  readonly frontend: string;
  readonly styles: readonly string[];
  readonly error?: string;
}

export interface RuntimeTemplateEntry {
  readonly descriptor: RuntimeTemplateDescriptor;
  readonly register: () => boolean | void | Promise<boolean | void>;
}

export class TemplatePackageError extends Error {
  readonly pluginId: string;
  constructor(pluginId: string, message: string) {
    super(message);
    this.pluginId = pluginId;
    this.name = 'TemplatePackageError';
  }
}
