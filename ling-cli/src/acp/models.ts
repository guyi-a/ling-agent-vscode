import {
  modelCatalog,
  normalizeConfig,
  resolveModelSelection,
  type CliOptions,
  type LingConfig,
  type ModelSelection,
} from "../config.js";

export interface AcpModelEntry {
  modelId: string;
  name: string;
  description: string;
  selection: ModelSelection;
}

export function acpModelEntries(config: LingConfig): AcpModelEntry[] {
  const catalog = modelCatalog(normalizeConfig(config));
  const names = catalog.map(
    (selection) => selection.modelLabel || selection.modelId,
  );
  const counts = new Map<string, number>();
  for (const name of names) {
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return catalog.map((selection, index) => {
    const baseName = names[index];
    const name =
      (counts.get(baseName) ?? 0) > 1
        ? `${baseName} (${selection.providerName})`
        : baseName;
    return {
      modelId: selection.compositeId,
      name,
      description: selection.providerName,
      selection,
    };
  });
}

export function findAcpSelection(
  config: LingConfig,
  modelId: string,
): ModelSelection | undefined {
  return acpModelEntries(config).find(
    (entry) => entry.modelId === modelId,
  )?.selection;
}

export function initialAcpSelection(
  config: LingConfig,
  options: Pick<
    CliOptions,
    "provider" | "model" | "baseUrl" | "api" | "effort"
  >,
): ModelSelection {
  return resolveModelSelection(normalizeConfig(config), {
    provider: options.provider,
    model: options.model,
    baseUrl: options.baseUrl,
    api: options.api,
    effort: options.effort,
    effortExplicit: true,
  });
}
