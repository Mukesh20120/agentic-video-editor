import { OperationRegistry } from '../registry';
import { manualCut, manualCutRemovalId } from './manualCut';
import { normalizeLoudness } from './normalizeLoudness';
import { captions } from './captions';
import { removeFillers } from './removeFillers';
import { removeRetakes } from './removeRetakes';
import { removeSilence } from './removeSilence';
import { removeUnnecessary } from './removeUnnecessary';

export { captions, removeRetakes, removeUnnecessary, manualCut, manualCutRemovalId, normalizeLoudness, removeFillers, removeSilence };
export { EN_FILLERS } from './fillers';

export function createDefaultRegistry(): OperationRegistry {
  const registry = new OperationRegistry();
  registry.register(removeSilence);
  registry.register(removeFillers);
  registry.register(manualCut);
  registry.register(normalizeLoudness);
  registry.register(removeRetakes);
  registry.register(removeUnnecessary);
  registry.register(captions);
  return registry;
}
