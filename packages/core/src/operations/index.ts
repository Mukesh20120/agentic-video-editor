import { OperationRegistry } from '../registry';
import { manualCut } from './manualCut';
import { normalizeLoudness } from './normalizeLoudness';
import { removeFillers } from './removeFillers';
import { removeSilence } from './removeSilence';

export { manualCut, normalizeLoudness, removeFillers, removeSilence };
export { EN_FILLERS } from './fillers';

export function createDefaultRegistry(): OperationRegistry {
  const registry = new OperationRegistry();
  registry.register(removeSilence);
  registry.register(removeFillers);
  registry.register(manualCut);
  registry.register(normalizeLoudness);
  return registry;
}
