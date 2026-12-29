/**
 * Build-safe list of module IDs a precompiled template frontend may leave
 * external.
 *
 * This file must stay free of runtime imports. `build/packageTemplate.ts`
 * loads it from Node, where Vue, Pinia, Vue Flow and the Tauri modules cannot
 * be evaluated. The runtime map in `sdkModules.ts` is checked against this
 * list at type-check time, so the allowlist and the host bridge cannot drift.
 */

export const TEMPLATE_SDK_VERSION = 1;

function moduleIds<const Ids extends readonly string[]>(ids: Ids): Ids {
  return ids;
}

export const TEMPLATE_SDK_MODULE_IDS = moduleIds([
  // Host framework singletons. Every template bundle must receive the host's
  // instances: a second Vue runtime breaks the renderer and component identity,
  // a second Pinia breaks store identity, and a second vue-i18n breaks locale
  // and message state.
  'vue',
  'pinia',
  'vue-i18n',
  '@vue-flow/core',
  '@vue-flow/background',
  '@vue-flow/controls',
  '@vue-flow/node-resizer',

  // Tauri wrappers. The host owns the single IPC implementation and the
  // capability scope; a template must not bundle its own copy.
  '@tauri-apps/api/core',
  '@tauri-apps/api/event',
  '@tauri-apps/api/window',
  '@tauri-apps/plugin-fs',
  '@tauri-apps/plugin-dialog',
  '@tauri-apps/plugin-opener',
  '@tauri-apps/plugin-notification',
  '@tauri-apps/plugin-window-state',
  'tauri-plugin-clipboard-api',

  // Core runtime modules imported by the official template packages. A
  // package may only reach core through these public module specifiers; any
  // other @core import is rejected by the package builder.
  '@core/agent/ToolRegistry',
  '@core/agent/templateTools',
  '@core/agent/mapOwnerTools',
  '@core/agent/editOperations',
  '@core/workspace/projectExecution',
  '@core/workspace/workspaceNavigation',
  '@core/notifications',
  '@core/workspace/liveLocators',
  '@core/workspace/selection',
  '@core/agent/applicationHost',
  '@core/agent/templateSkills',
  '@core/agent/projectDiscovery',
  '@core/agent/orchestration/roles',
  '@core/agent/orchestration/externalEvents',
  '@core/agent/orchestration/taskDispatchGuards',
  '@core/agent/orchestration/nativeAuthority',
  '@core/agent/orchestration/canvasApprovalWakeup',
  '@core/assetLanding/commit',
  '@core/lib/materialAtlas',
  '@core/components/EventLogicEditor.vue',
  '@core/components/material/MaterialLibrary.vue',
  '@core/components/CanvasMaterialLibrary.vue',
  '@core/components/schema/SchemaForm.vue',
  '@core/components/shared/RuntimeCreationOptions.vue',
  '@core/components/shared/ZoomablePreview.vue',
  '@core/composables/useMapHistory',
  '@core/database/integrity',
  '@core/i18n',
  '@core/modelManagement/generationRegistry',
  '@core/plugins/built-in/serializers/JSSerializer',
  '@core/plugins/built-in/utils/conditionRenderer',
  '@core/plugins/built-in/utils/runtimeDiscovery',
  '@core/plugins/core/PluginRegistry',
  '@core/plugins/core/jsPluginManifest',
  '@core/plugins/core/projectHooks',
  '@core/plugins/core/templateMapCommands',
  '@core/plugins/core/templateDatabaseSeeds',
  '@core/plugins/core/templateSerialization',
  '@core/plugins/core/capabilityProviders',
  '@core/plugins/core/dataConverters',
  '@core/plugins/core/verificationRunners',
  '@core/plugins/core/computerUseVerification',
  '@core/plugins/runtime/composition',
  '@core/plugins/sdk',
  '@core/plugins/ui',
  '@core/schema/rowContext',
  '@core/schema/widgetRegistry',
  '@core/services/EventFileService',
  '@core/services/mapHistoryOwner',
  '@core/services/mapCommands',
  '@core/services/mapEventCommands',
  '@core/services/mapFolderCommands',
  '@core/services/mapFolderExpansion',
  '@core/services/mapLayerCommands',
  '@core/services/mapSelection',
  '@core/services/mapTreeCommands',
  '@core/services/materialAtlasBrowser',
  '@core/services/projectTemplate',
  '@core/services/dialogSystem',
  '@core/services/fsSystem',
  '@core/services/materialPaths',
  '@core/services/persistence',
  '@core/services/projectRun',
  '@core/services/sampleWalkingTemplate',
  '@core/store/editorApi',
  '@core/store/useAgentWorkspaceStore',
  '@core/store/useCanvasSetStore',
  '@core/store/useDatabaseStore',
  '@core/store/usePluginStore',
  '@core/store/useProjectStore',
  '@core/store/useAssetCanvasStore',
  '@core/store/useLocalModelSettingsStore',
  '@core/utils/path'
]);

export type TemplateSdkModuleId = (typeof TEMPLATE_SDK_MODULE_IDS)[number];
