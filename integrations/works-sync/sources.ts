/**
 * Registre des sources. Pour ajouter une source (tableur Google, API JSON…) : écrire son
 * adaptateur (même interface que csvAdapter), l'ajouter ici et à SourceConfig (types.ts).
 */
import { csvAdapter } from './csv.ts';
import type { SourceAdapter, SourceConfig, SourceData } from './types.ts';

const ADAPTERS: Record<string, SourceAdapter> = {
  csv: csvAdapter as SourceAdapter,
};

export async function readSource(config: SourceConfig, dir: string): Promise<SourceData> {
  const adapter = ADAPTERS[config.type];
  if (!adapter) throw new Error(`Source inconnue : « ${config.type} » (disponibles : ${Object.keys(ADAPTERS).join(', ')})`);
  return adapter.read(config, dir);
}
