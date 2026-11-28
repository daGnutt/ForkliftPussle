import { addCleanBotMeshes } from './cleanbot.js';
import { addInspectorMeshes } from './inspector.js';
import { addConeBotMeshes } from './conebot.js';
import { addTapeBotMeshes } from './tapebot.js';
import { addFixBotMeshes } from './fixbot.js';
import { addBotHatch } from './common.js';
import { addPallet, addStack } from '../gl/models.js';

export function addBotMeshes(om, tm, g) {
  addTapeBotMeshes(om, g);
  addConeBotMeshes(om, g);
  addBotHatch(om, g);
  addInspectorMeshes(om, tm, g);
  addCleanBotMeshes(om, g);
  addFixBotMeshes(om, tm, g, { addPallet, addStack });
}
