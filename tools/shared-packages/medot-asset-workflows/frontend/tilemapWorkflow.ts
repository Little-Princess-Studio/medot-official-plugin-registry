import { i18n } from '@core/i18n';
import { listGenerationAdapters } from '@core/modelManagement/generationRegistry';
import type { TemplateCanvasWorkflowFactory } from '@core/plugins/types';
import type { TransformKind } from '@core/store/assetCanvasModel';
import type { TransformParamUpdate } from '@core/store/assetCanvasStoreTypes';

export const insertTilemapWorkflow: TemplateCanvasWorkflowFactory = ({ kind, position, scope }) => {
  if (kind !== 'tilemap' || scope === undefined) return { status: 'refused' };
  const adapter = listGenerationAdapters().find(item => item.pipeline === undefined && item.referenceCount >= 1 && item.sizes.includes('1024x1024'));
  if (adapter === undefined) return { status: 'refused' };
  const label = (key: string) => i18n.global.t(`assetCanvas.tilemap.${key}`);
  const at = (x: number, y: number) => ({ x: position.x + x, y: position.y + y });
  const transform = (kind: TransformKind, key: string, x: number, y: number, params?: TransformParamUpdate) => {
    const node = scope.addTransformNode(kind, label(key), at(x, y));
    node.labelIsDefault = false;
    if (params !== undefined) scope.setTransformParams(node.id, params);
    return node;
  };
  const generation = (key: string, prompt: string, y: number) => {
    const text = scope.createTextSource(prompt, label(`${key}Prompt`), at(0, y));
    if (text.status !== 'created') throw new Error('Could not create map prompt');
    const node = scope.addGenerationNode(label(key), at(300, y));
    node.generationReview = { required: true };
    scope.setGenerationRecipe(node.id, { provider: adapter.provider, model: adapter.model, size: '1024x1024', prompt });
    scope.connect(text.address.nodeId, node.id, { targetPortId: 'prompt' });
    return node;
  };
  const output = (source: string, key: string, x: number, y: number) => {
    const node = transform('outputImage', key, x, y);
    scope.connect(source, node.id);
  };
  const reference = generation('reference', 'A coherent traditional 2D RPG village pixel art scene, green grass, warm dirt paths, one blue-roof timber cottage and one broadleaf tree. Consistent top-and-front orthographic RPG projection, small crisp square pixels, limited natural palette, light from upper left. No text, interface or grid.', 0);
  const textures = ['grass', 'dirt'].map((key, index) => {
    const y = 380 + index * 380;
    const material = key === 'grass' ? 'green grass, sparse tiny low-contrast grass tufts' : 'warm light-brown packed dirt, tiny low-contrast grains';
    const node = generation(key, `Use the reference only for palette and pixel style. Fill the entire square with uniform top-down ${material} texture. Small crisp square pixels, uniform density and lighting, no objects, shadows, road outlines, borders, panels or text. Intended for repeatable RPG terrain.`, y);
    scope.connect(reference.id, node.id, { targetPortId: 'input' });
    const repeat = transform('repeatTerrain', `${key}Repeat`, 650, y);
    scope.connect(node.id, repeat.id);
    output(repeat.id, `${key}Output`, 1000, y);
    return repeat;
  });
  const roads = transform('roadTileset', 'roads', 1000, 0);
  if (textures[0] !== undefined && textures[1] !== undefined) {
    scope.connect(textures[0].id, roads.id, { targetPortId: 'grass', artifactSlotKeys: ['tile'] });
    scope.connect(textures[1].id, roads.id, { targetPortId: 'dirt', artifactSlotKeys: ['tile'] });
  }
  output(roads.id, 'roadsOutput', 1350, 0);
  for (const [index, key] of ['tree', 'building'].entries()) {
    const y = 1140 + index * 420;
    const object = key === 'tree' ? 'one broadleaf tree with brown trunk' : 'one small blue-roof timber cottage';
    const node = generation(key, `Use the reference for palette, pixel scale and traditional 2D RPG top-and-front projection. Show ${object} alone, centered, fully visible with wide margins, on flat solid magenta background #ff00ff. Preserve style and lighting from upper left. No ground, other objects, cast shadow, text or checkerboard.`, y);
    scope.connect(reference.id, node.id, { targetPortId: 'input' });
    const keyNode = transform('chromaKey', `${key}Key`, 650, y, { keyColor: '#ff00ff', tolerance: 100, smoothness: 0, spill: 0 });
    scope.connect(node.id, keyNode.id);
    const adjust = transform('frameAdjust', `${key}Size`, 1000, y, { crop: { x: 0, y: 0, width: 1024, height: 1024 }, resize: { width: 192, height: 192 }, cell: { width: 256, height: 256 }, offset: { x: 16, y: 0 }, sampling: 'nearest' });
    scope.connect(keyNode.id, adjust.id);
    const shadow = transform('objectShadow', `${key}Shadow`, 1350, y);
    scope.connect(adjust.id, shadow.id);
    output(adjust.id, `${key}Output`, 1700, y);
    output(shadow.id, `${key}ShadowOutput`, 1700, y + 200);
  }
  return { status: 'inserted', nodeId: reference.id };
};
