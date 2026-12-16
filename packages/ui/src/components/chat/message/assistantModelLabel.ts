import { getClaudeModelEffort, getProviderModelDisplayName } from '@/lib/modelDisplay';
import { modelVariantNames } from '@/lib/modelVariants';
import { NATIVE_PROVIDER_CLAUDE } from '@/lib/native-agents/ids';
import { findCatalogModel } from '@/lib/opencode/model';
import type { ProviderWithModelList } from '@/stores/config/types';

export const assistantModelLabel = ({ providerId, provider, modelId, variant, turnVariant }: {
  providerId: string | null | undefined;
  provider: ProviderWithModelList | undefined;
  modelId: string | null | undefined;
  variant: string | null | undefined;
  turnVariant: string | null | undefined;
}) => {
  const claude = providerId === NATIVE_PROVIDER_CLAUDE;
  const modelName = getProviderModelDisplayName(provider, modelId, { separateEffort: claude }) || undefined;
  const explicit = (claude ? getClaudeModelEffort(modelId) : undefined) || variant?.trim() || turnVariant || undefined;
  const hasLevels = Boolean(modelId) && modelVariantNames(findCatalogModel(provider?.models, modelId ?? '')).length > 0;
  return { modelName, effort: explicit ?? (hasLevels ? 'Default' : undefined) };
};
