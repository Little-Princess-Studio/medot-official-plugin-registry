import { i18n } from '@core/i18n';
import { listGenerationAdapters } from '@core/modelManagement/generationRegistry';
import type { TemplateCanvasWorkflowFactory } from '@core/plugins/types';
import type { TransformKind } from '@core/store/assetCanvasModel';
import type { TransformParamUpdate } from '@core/store/assetCanvasStoreTypes';

export interface SceneLayerSpec {
  readonly key: string;
  readonly prompt: string;
  readonly color?: string;
  readonly isBase?: boolean;
  readonly packPropAtlas?: boolean;
}

export interface SceneLayeringPreset {
  readonly kind: string;
  readonly i18nPrefix: string;
  readonly size: number;
  readonly resolution: string;
  /** Optional target pixel-art output size (e.g. generate at 1024, nearest-downscale to 512 after chromaKey). */
  readonly targetSize?: number;
  /** When true, pack all non-base transparent layers into one deduplicated 512x512 tileset sheet via tilesetPack. */
  readonly packCompactTileset?: boolean;
  readonly scenePrompt: string;
  readonly layers: readonly SceneLayerSpec[];
}

const PREFERRED_MODEL = 'minimax_h3_image_pruned_w4a8.safetensors';

export const OUTDOOR_SCENE_PRESET: SceneLayeringPreset = {
  kind: 'scene-outdoor',
  i18nPrefix: 'assetCanvas.sceneLayering.outdoor',
  size: 2048,
  resolution: '2048x2048',
  scenePrompt: 'Draw one complete 2048x2048 pixel art overworld map of a classic 2D RPG outdoor scene (replace this theme with your town, village, harbour, or plaza). Show the entire playable area within the canvas using a single consistent orthographic RPG map viewpoint: see each roof and south-facing facade, no horizon, no vanishing points, no tilted isometric grid. Leave clear walkable streets and plazas between buildings, perimeter walls, market props, and vegetation. Crisp hand-pixeled edges, deliberate pixel clusters, limited palette, consistent short shadows, no labels, no UI, no characters.',
  layers: [
    {
      key: 'ground',
      isBase: true,
      prompt: 'Edit this exact 2048x2048 RPG map into a completely flat, bare ground texture. Remove all buildings, walls, gates, props, crates, stalls, vegetation, and any cast shadows. Replace their entire footprints with continuous walkable terrain matching the original streets and plazas. Preserve framing and pixel density.'
    },
    {
      key: 'walls',
      color: '#db0596',
      prompt: 'Extract only the perimeter walls, fences, corner posts, and gate structures from this exact 2048x2048 RPG map at their exact original coordinates and sizes. Remove buildings, props, vegetation, ground, and cast shadows. Replace everything removed with flat pure magenta RGB 255,0,255. Crisp pixel edges, no purple outlines or labels.'
    },
    {
      key: 'buildings',
      color: '#f30bf3',
      prompt: 'Extract only the buildings (roofs, walls, doors, steps) from this exact 2048x2048 orthographic pixel-art map at their exact original coordinates and sizes. Remove boundary walls, props, vegetation, ground, and cast shadows. Replace everything removed with flat pure magenta RGB 255,0,255. Keep hard pixel edges, no purple halo, no rearrangement.'
    },
    {
      key: 'props',
      color: '#fc13b4',
      packPropAtlas: true,
      prompt: 'Extract only the loose interactive and decorative props (stalls, wells, crates, barrels, carts, lamps, signs) from this exact 2048x2048 pixel-art map at their exact original coordinates and sizes. Replace all roofs, buildings, walls, ground, vegetation, and cast shadows with uniform pure magenta RGB 255,0,255. Sharp original outlines, no colored halo.'
    },
    {
      key: 'vegetation',
      color: '#f9069e',
      prompt: 'Extract only the trees, bushes, and plants from this exact 2048x2048 pixel-art map at their exact original coordinates and sizes. Remove roofs, walls, ground, props, and cast shadows. Replace everything removed with uniform pure magenta RGB 255,0,255. Keep crisp original silhouettes, no recoloring or labels.'
    }
  ]
};

export const INTERIOR_SCENE_PRESET: SceneLayeringPreset = {
  kind: 'scene-interior',
  i18nPrefix: 'assetCanvas.sceneLayering.interior',
  size: 1024,
  resolution: '1024x1024',
  targetSize: 512,
  packCompactTileset: true,
  scenePrompt: 'Masterpiece 16-bit JRPG top-down interior pixel art map in the style of classic RPG Maker VX Ace and Chrono Trigger / Octopath pixel interiors (replace this theme with your train carriage, tavern, room, or hall). Orthographic RPG interior view: ornate north wall with warm brass wall lamps and arched night windows, richly textured wooden plank floor with a centered runner carpet, neatly arranged booths/tables/small props aligned cleanly to a 16x16 room grid with a wide open central walkable aisle (3-4 tiles wide) sized for 32x32 characters. Fine hand-crafted pixel shading, cohesive warm atmospheric lighting, clean dark outlines, refined material detail (wood grain, brass, velvet, glass), no horizon, no tilted isometric perspective, no characters, no UI, no text.',
  layers: [
    {
      key: 'floor',
      isBase: true,
      prompt: 'Edit this exact 1024x1024 16-bit RPG interior map into a completely flat, bare walkable floor and central runner carpet surface. Remove all walls, doors, windows, furniture, seats, tables, luggage, lamps, and cast shadows. Extend the wooden plank floor and carpet cleanly where objects stood. Keep fine 16-bit pixel shading and exact framing.'
    },
    {
      key: 'walls',
      color: '#ff00ff',
      prompt: 'Extract only the interior structural walls, wooden wainscoting, outer wall trim, doors, wall-mounted lamps, and complete arched windows (keeping window frames, glass panes, and exterior night view intact) from this exact 1024x1024 RPG interior map at their exact original coordinates, sizes, and colors. Replace the floor, carpets, seats, tables, furniture, loose props, and cast shadows with flat solid pure magenta RGB 255,0,255. Clean hard pixel edges, no purple halo.'
    },
    {
      key: 'furniture',
      color: '#ff00ff',
      prompt: 'Keep only the large floor-standing furniture and fixed fixtures (booths, seats, tables, counters, cabinets, beds) from this exact 1024x1024 RPG interior map at their exact original positions, shapes, and original colors. Erase all walls, windows, doors, wall lamps, outer border, floor, carpets, small tabletop props, and cast shadows, filling every erased area with flat solid pure magenta RGB 255,0,255. Clean hard pixel edges, no purple tint.'
    },
    {
      key: 'props',
      color: '#ff00ff',
      packPropAtlas: true,
      prompt: 'Extract ONLY the small loose freestanding/tabletop props and luggage (suitcases, teapots, lanterns, bottles, menus, plants) already present on the floor or tables in this exact 1024x1024 RPG interior map at their exact original coordinates and colors. Strictly erase ALL walls, windows, window frames, wall lamps, booths, seats, tables, floor, and shadows, filling them with flat solid pure magenta RGB 255,0,255. Do NOT include any windows or large furniture. Clean hard pixel edges, no purple halo.'
    }
  ]
};

function selectReferenceImageAdapter(resolution: string) {
  const adapters = listGenerationAdapters();
  const preferred = adapters.find(
    (item) => item.model === PREFERRED_MODEL && item.provider === 'comfyui'
      && item.pipeline === undefined && item.referenceCount >= 1 && item.sizes.includes(resolution)
  );
  if (preferred) return preferred;
  return adapters.find(
    (item) => item.pipeline === undefined && item.referenceCount >= 1 && item.sizes.includes(resolution)
  );
}

export function buildSceneLayeringWorkflow(
  preset: SceneLayeringPreset
): TemplateCanvasWorkflowFactory {
  return ({ kind, position, scope }) => {
    if (kind !== preset.kind || scope === undefined) return { status: 'refused' };
    const label = (key: string) => i18n.global.t(`${preset.i18nPrefix}.${key}`);
    const common = (key: string, params?: Record<string, unknown>) =>
      params ? i18n.global.t(`assetCanvas.sceneLayering.common.${key}`, params) : i18n.global.t(`assetCanvas.sceneLayering.common.${key}`);
    const adapter = selectReferenceImageAdapter(preset.resolution);
    if (adapter === undefined) {
      return { status: 'refused', reason: common('missingModel', { resolution: preset.resolution }) };
    }
    const at = (x: number, y: number) => ({ x: position.x + x, y: position.y + y });
    const transform = (transformKind: TransformKind, name: string, x: number, y: number, params?: TransformParamUpdate) => {
      const node = scope.addTransformNode(transformKind, name, at(x, y));
      node.labelIsDefault = false;
      if (params !== undefined) scope.setTransformParams(node.id, params);
      return node.id;
    };
    const generation = (key: string, prompt: string, y: number, reference?: string) => {
      const text = scope.createTextSource(prompt, common('promptFor', { layer: label(key) }), at(0, y));
      if (text.status !== 'created') throw new Error(`Could not create scene layering prompt for ${key}`);
      const node = scope.addGenerationNode(label(key), at(340, y));
      node.labelIsDefault = false;
      node.generationReview = { required: true };
      scope.setGenerationRecipe(node.id, { provider: adapter.provider, model: adapter.model, size: preset.resolution, prompt });
      scope.connect(text.address.nodeId, node.id, { targetPortId: 'prompt' });
      if (reference !== undefined) scope.connect(reference, node.id, { targetPortId: 'input' });
      return node.id;
    };

    const scene = generation('scene', preset.scenePrompt, 0);
    const downscale = preset.targetSize !== undefined && preset.targetSize !== preset.size ? preset.targetSize : undefined;
    const maybeScale = (sourceId: string, name: string, y: number): string => {
      if (downscale === undefined) return sourceId;
      const scaled = transform('frameAdjust', `${name} · ${downscale}px`, 1040, y, {
        crop: { x: 0, y: 0, width: preset.size, height: preset.size },
        resize: { width: downscale, height: downscale },
        cell: { width: downscale, height: downscale },
        offset: { x: 0, y: 0 },
        sampling: 'box'
      });
      scope.connect(sourceId, scaled);
      return scaled;
    };

    let base = '';
    const transparentLayers: string[] = [];
    for (const [index, layer] of preset.layers.entries()) {
      const y = (index + 1) * 520;
      const name = label(layer.key);
      const raw = generation(layer.key, layer.prompt, y, scene);
      const outX = downscale !== undefined ? 1380 : 1040;
      const compX = downscale !== undefined ? 1740 : 1420;
      const output = transform('outputImage', `${name} · PNG`, outX + (layer.isBase && preset.packCompactTileset ? 360 : 0), y);
      if (layer.isBase) {
        const finalFloor = maybeScale(raw, name, y);
        if (preset.packCompactTileset) {
          const floorPacker = transform('tilesetPack', `${name} · A5`, outX, y, {
            tileSize: 32,
            sheetWidth: 256,
            sheetHeight: 512,
            layout: 'grid',
            mode: 'tiles',
            defaultBlocked: false,
            reserveFirstTile: false,
            dedupeThreshold: 12,
            minAlpha: 128,
            minObjectArea: 16
          });
          scope.connect(finalFloor, floorPacker, { targetPortId: 'input' });
          scope.connect(floorPacker, output);
        } else {
          scope.connect(finalFloor, output);
        }
        base = finalFloor;
        continue;
      }
      const transparent = transform('chromaKey', `${name} · ${common('despill')}`, 690, y, {
        keyColor: layer.color ?? '#ff00ff',
        tolerance: 100,
        smoothness: 0,
        spill: 100
      });
      scope.connect(raw, transparent);
      const finalLayer = maybeScale(transparent, name, y);
      transparentLayers.push(finalLayer);
      scope.connect(finalLayer, output);
      const composite = transform('maskedComposite', `${common('overlay')} · ${name}`, compX, y, {
        sourceAnchor: { x: 0, y: 0 },
        targetAnchor: { x: 0, y: 0 },
        frameOffsets: [{ x: 0, y: 0 }],
        mode: 'sourceOver'
      });
      scope.connect(base, composite, { targetPortId: 'frames', ...(index === 1 ? {} : { artifactSlotKeys: ['frame:0'] }) });
      scope.connect(finalLayer, composite, { targetPortId: 'patch' });
      base = composite;
      if (layer.packPropAtlas) {
        const atlas = transform('scatterSlice', common('propAtlas'), outX, y + 230, {
          mode: 'alpha', threshold: 0, mergeGap: 0, minPixels: 24, minSide: 1, format: 'png', outputMode: 'gridAtlas'
        });
        scope.connect(finalLayer, atlas);
        scope.connect(atlas, transform('outputImage', common('propAtlasOutput'), compX + 360, y + 230));
      }
    }
    const finalX = downscale !== undefined ? 2100 : 1780;
    scope.connect(base, transform('outputImage', label('compositeOutput'), finalX, preset.layers.length * 520), { artifactSlotKeys: ['frame:0'] });
    if (preset.packCompactTileset && transparentLayers.length > 0) {
      const packY = (preset.layers.length + 1) * 520;
      const packer = transform('tilesetPack', i18n.global.t('assetCanvas.transforms.tilesetPack'), finalX - 360, packY, {
        tileSize: 32,
        sheetWidth: 512,
        sheetHeight: 512,
        layout: 'twoColumn8x16',
        reserveFirstTile: true,
        dedupeThreshold: 14,
        minAlpha: 128,
        minObjectArea: 16
      });
      for (const layerId of transparentLayers) {
        scope.connect(layerId, packer, { targetPortId: 'input' });
      }
      scope.connect(packer, transform('outputImage', `${i18n.global.t('assetCanvas.transforms.tilesetPack')} · PNG`, finalX, packY));
    }
    return { status: 'inserted', nodeId: scene };
  };
}

export const insertOutdoorSceneLayeringWorkflow = buildSceneLayeringWorkflow(OUTDOOR_SCENE_PRESET);
export const insertInteriorSceneLayeringWorkflow = buildSceneLayeringWorkflow(INTERIOR_SCENE_PRESET);
