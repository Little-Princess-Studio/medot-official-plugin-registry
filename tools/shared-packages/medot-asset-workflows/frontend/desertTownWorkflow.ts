import { buildSceneLayeringWorkflow, type SceneLayeringPreset } from './sceneLayeringWorkflow';

const DESERT_TOWN_PRESET: SceneLayeringPreset = {
  kind: 'desert-town',
  i18nPrefix: 'assetCanvas.desertTown',
  size: 2048,
  resolution: '2048x2048',
  scenePrompt: 'Draw one complete 2048x2048 pixel art overworld map of a large inhabited desert trading town for a classic 2D RPG. Show the entire town within the canvas, with a narrow border of open sand around it. Use a single consistent orthographic RPG map viewpoint: see each roof and its south-facing facade, no horizon, no vanishing points, no tilted isometric grid. Arrange about 24 distinct small adobe and sandstone houses across six walkable neighborhoods connected by clear sandy streets. A broad street leads from the gate at the bottom to a central paved bazaar square with colored cloth awnings and a stone well. Include a small palm courtyard on the east side, a caravan yard near the gate, and low sandstone perimeter walls. Keep street crossings visible, leave gaps around buildings, and give the town a readable game-map layout. Ochre sand, cream masonry, terracotta roofs, accents of turquoise and date-palm green, consistent short shadows. Crisp hand-pixeled edges, deliberate pixel clusters, limited palette, no smooth gradients, no labels, no UI, no lettering. Use most of the canvas for the streets and neighborhoods.',
  layers: [
    {
      key: 'ground',
      isBase: true,
      prompt: 'Edit this exact 2048x2048 RPG map into a completely flat, bare floor texture. Paint out every rectangular masonry enclosure: erase the full top, bottom, left and right walls, their corner posts, gates and shadows. Replace their entire footprints with the same continuous golden sand as the streets. The only other material is the existing central square of light flat paving, kept in its original position and dimensions. Remove all houses, trees, well, stalls, carts, crates and any cast shadow. The result is a continuous field of yellow sand with one rectangular light paved square. No raised edges, outlines, wall traces, or objects anywhere. Preserve framing and pixel density.'
    },
    {
      key: 'walls',
      color: '#db0596',
      prompt: 'Extract only the low sandstone boundary walls, corner posts and gate structures enclosing the neighborhoods of this exact desert RPG map. Preserve every wall segment, original openings and coordinates at 2048x2048; retain wall masonry and capstones, remove houses even when they touch the walls, palm trees, props, floor and ground shadows. Everything removed is flat pure magenta RGB 255,0,255. Do not invent missing walls or close gaps. Crisp pixels, no outlines or labels.'
    },
    {
      key: 'buildings',
      color: '#f30bf3',
      prompt: 'Extract only the building layer from this exact orthographic pixel-art desert town. Keep every house, its roofs, walls, doors and steps at the exact original 2048x2048 coordinates and size. Distinguish the low continuous neighborhood walls from houses even where they meet: keep the houses and remove the boundary walls. Remove trees, stalls, well, crates, ground and shadows cast on the ground. Replace everything removed with flat pure magenta RGB 255,0,255. Keep hard pixel edges, no purple outlines, no rearrangement, no grid, no labels.'
    },
    {
      key: 'props',
      color: '#fc13b4',
      packPropAtlas: true,
      prompt: 'Extract the loose market props from this exact pixel-art map: fabric stalls, the round stone well, freestanding crates, barrels and carts. Keep their exact size and coordinates. Paint over all roofs, houses, walls, gates, paving, sand, vegetation and ground shadows with uniform pure magenta rgb(255,0,255). Output only the isolated market props on magenta, with sharp original outlines and no colored halo.'
    },
    {
      key: 'vegetation',
      color: '#f9069e',
      prompt: 'Extract only the palm trees and shrubs of this exact pixel-art desert town, including trunks and leaves, at their exact original sizes and locations within the same 2048x2048 canvas. Remove roofs, stonework, ground, stalls and ground shadows. Replace everything removed with uniform pure magenta RGB 255,0,255. Keep crisp original silhouettes; no recoloring, new vegetation, outlines or labels.'
    }
  ]
};

export const insertDesertTownWorkflow = buildSceneLayeringWorkflow(DESERT_TOWN_PRESET);
