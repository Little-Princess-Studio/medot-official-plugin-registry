import { i18n } from '@core/i18n';
import { listGenerationAdapters } from '@core/modelManagement/generationRegistry';
import type { TemplateCanvasWorkflowFactory } from '@core/plugins/types';
import type { TransformKind } from '@core/store/assetCanvasModel';
import type { TransformParamUpdate } from '@core/store/assetCanvasStoreTypes';

const PREFERRED_MODEL = 'minimax_h3_image_pruned_w4a8.safetensors';
const RESOLUTION = '1024x1024';

const DEFAULT_PROMPT =
  'Masterpiece 16-bit JRPG 2-head-tall chibi pixel art character sprite sheet for RPG Maker VX Ace (replace with your character appearance and outfit). 3 columns x 4 rows grid centered strictly inside the middle 768x1024 region with 128px flat solid lime-green (#00ff00) margins on left and right, each cell 256x256 square with character centered horizontally and feet aligned to cell bottom. Row 1 (DOWN): front view facing viewer (left-step, idle, right-step); Row 2 (LEFT): left side profile walking left; Row 3 (RIGHT): right side profile walking right; Row 4 (UP): STRICT BACK VIEW facing away from viewer showing ONLY back of head/hat/hair and coat back — NO eyes, NO face visible. Crisp dark pixel outlines, cohesive lighting, flat solid pure #00ff00 background, NO grid lines, NO cast shadow, NO text.';

function selectImageAdapter() {
  const candidates = listGenerationAdapters().filter((adapter) => adapter.sizes.includes(RESOLUTION));
  return candidates.find((adapter) => adapter.model === PREFERRED_MODEL)
    ?? candidates.find((adapter) => adapter.defaultForProvider)
    ?? candidates[0];
}

export const insertFastWalkingWorkflow: TemplateCanvasWorkflowFactory = ({ kind, position, scope }) => {
  if (kind !== 'walking-fast' || scope === undefined) return { status: 'refused' };
  const label = (key: string) => String(i18n.global.t(`assetCanvas.walkingFast.${key}`));
  const adapter = selectImageAdapter();
  if (adapter === undefined) {
    return { status: 'refused', reason: label('missingModel') };
  }

  const at = (x: number, y: number) => ({ x: position.x + x, y: position.y + y });
  const transform = (transformKind: TransformKind, name: string, x: number, y: number, params?: TransformParamUpdate) => {
    const node = scope.addTransformNode(transformKind, name, at(x, y));
    node.labelIsDefault = false;
    if (params !== undefined) scope.setTransformParams(node.id, params);
    return node.id;
  };

  const text = scope.createTextSource(DEFAULT_PROMPT, label('prompt'), at(0, 240));
  if (text.status !== 'created') {
    return { status: 'refused', reason: 'Could not create walking prompt text source' };
  }

  const generation = scope.addGenerationNode(label('generate'), at(340, 240));
  generation.labelIsDefault = false;
  generation.generationReview = { required: true };
  scope.setGenerationRecipe(generation.id, {
    provider: adapter.provider,
    model: adapter.model,
    size: RESOLUTION,
    prompt: DEFAULT_PROMPT
  });
  scope.connect(text.address.nodeId, generation.id, { targetPortId: 'prompt' });

  const matte = transform('chromaKey', label('matte'), 680, 240, {
    keyColor: '#00ff00',
    tolerance: 60,
    smoothness: 0,
    spill: 0
  });
  scope.connect(generation.id, matte);

  const scale = transform('frameAdjust', label('scale'), 1020, 240, {
    crop: { x: 128, y: 0, width: 768, height: 1024 },
    resize: { width: 96, height: 128 },
    cell: { width: 96, height: 128 },
    offset: { x: 0, y: 0 },
    sampling: 'box'
  });
  scope.connect(matte, scale);

  const grid = transform('gridExtract', label('splitGrid'), 1360, 240, {
    frameWidth: 32,
    frameHeight: 32,
    frameCount: 12,
    startFrame: 0,
    outputMode: 'files'
  });
  scope.connect(scale, grid);

  const align = transform('frameAlign', label('alignFrames'), 1700, 240, {
    horizontalAlign: 'center',
    verticalAlign: 'bottom',
    bottomPadding: 0,
    offsetX: 0,
    offsetY: 0,
    minAlpha: 128
  });
  for (let i = 0; i < 12; i++) {
    scope.connect(grid, align, { artifactSlotKeys: [`frame:${i}`], targetOrder: i });
  }

  const reassemble = transform('frameReassemble', label('reassemble'), 2040, 120, {
    cols: 3,
    rows: 4
  });
  for (let i = 0; i < 12; i++) {
    scope.connect(align, reassemble, { artifactSlotKeys: [`frame:${i}`], targetOrder: i });
  }

  const sheetOut = transform('outputImage', label('sheetOutput'), 2380, 120);
  scope.connect(reassemble, sheetOut);

  const directions = [
    { key: 'down', row: 0, y: 360 },
    { key: 'left', row: 1, y: 560 },
    { key: 'right', row: 2, y: 760 },
    { key: 'up', row: 3, y: 960 }
  ] as const;

  for (const dir of directions) {
    const gif = transform('gifCompose', label(`preview_${dir.key}`), 2040, dir.y, {
      delayMs: 160,
      sequence: [0, 1, 2, 1]
    });
    for (let col = 0; col < 3; col++) {
      scope.connect(align, gif, { artifactSlotKeys: [`frame:${dir.row * 3 + col}`], targetOrder: col });
    }
    const gifOut = transform('outputGif', label(`previewOut_${dir.key}`), 2380, dir.y);
    scope.connect(gif, gifOut);
  }

  return { status: 'inserted', nodeId: generation.id };
};
