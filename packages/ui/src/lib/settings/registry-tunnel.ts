import { normalizeFrpcHostname, normalizeFrpcPublicUrl } from '@/components/sections/openchamber/frpcTunnelSettings';
import { z } from 'zod';
import {
  fromSchema,
  mapParser,
  parseBoolean,
  parseFiniteNumber,
  parseIntegerInRange,
  parseManagedRemoteTunnelPresetTokens,
  parseManagedRemoteTunnelPresets,
  parseNonEmptyTrimmedString,
  parseNullableFiniteNumber,
  parseNullableTrimmedPath,
  parseNullableTrimmedString,
  parseOneOf,
  parseTrimmedString,
  type ManagedRemoteTunnelPreset,
  type SettingsParser,
} from './parsers';
import type { SettingsFieldSpec } from './registry';

const field = <T>(spec: SettingsFieldSpec<T>): SettingsFieldSpec<T> => spec;

/** frpc port: `null` clears; an integer in 1–65535 keeps it. */
const parseFrpcPort: SettingsParser<number | null> = (value) => {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 65535) return undefined;
  return value;
};

/** frpc public URL: `null` clears; '' becomes null; anything that is not a bare https origin is dropped. */
const parseFrpcPublicUrl: SettingsParser<string | null> = (value) => {
  if (value === null) return null;
  if (typeof value !== 'string') return undefined;
  if (!value.trim()) return null;
  const normalized = normalizeFrpcPublicUrl(value);
  return normalized || undefined;
};

/** frpc hostname/custom domain: `null` clears; '' becomes null; an unparseable host is dropped. */
const parseFrpcHostname: SettingsParser<string | null> = (value) => {
  if (value === null) return null;
  if (typeof value !== 'string') return undefined;
  if (!value.trim()) return null;
  const normalized = normalizeFrpcHostname(value);
  return normalized || undefined;
};

export const TUNNEL_REGISTRY_FIELDS = {
  tunnelProvider: field({ scope: 'instance', parse: mapParser(parseNonEmptyTrimmedString, (value) => value.toLowerCase()) }),
  tunnelMode: field({ scope: 'instance', parse: fromSchema(z.string().transform((value) => value.trim().toLowerCase()).pipe(z.enum(['quick', 'managed-remote', 'managed-local', 'serve', 'funnel']))) }),
  tunnelHttpsPort: field({ scope: 'instance', parse: parseIntegerInRange(1, 65535) }),
  tunnelBootstrapTtlMs: field({ scope: 'instance', parse: parseNullableFiniteNumber }),
  tunnelSessionTtlMs: field({ scope: 'instance', parse: parseFiniteNumber }),
  managedLocalTunnelConfigPath: field({ scope: 'instance', parse: parseNullableTrimmedPath }),
  managedRemoteTunnelHostname: field({ scope: 'instance', parse: parseTrimmedString }),
  managedRemoteTunnelToken: field({ scope: 'instance', secret: true, parse: parseNullableTrimmedString }),
  hasManagedRemoteTunnelToken: field({ scope: 'instance', computed: true, parse: parseBoolean }),
  managedRemoteTunnelPresets: field<ManagedRemoteTunnelPreset[]>({ scope: 'instance', parse: parseManagedRemoteTunnelPresets }),
  managedRemoteTunnelSelectedPresetId: field({ scope: 'instance', parse: parseNonEmptyTrimmedString }),
  managedRemoteTunnelPresetTokens: field({ scope: 'instance', secret: true, parse: parseManagedRemoteTunnelPresetTokens }),

  // ── frpc tunnel provider (instance) ──
  frpcProxyType: field({ scope: 'instance', parse: parseOneOf(['tcp', 'http']) }),
  frpcServerAddress: field({ scope: 'instance', parse: parseNullableTrimmedPath }),
  frpcServerPort: field({ scope: 'instance', parse: parseFrpcPort }),
  frpcRemotePort: field({ scope: 'instance', parse: parseFrpcPort }),
  frpcPublicUrl: field({ scope: 'instance', parse: parseFrpcPublicUrl }),
  frpcCustomDomain: field({ scope: 'instance', parse: parseFrpcHostname }),
  frpcPublicHostname: field({ scope: 'instance', parse: parseFrpcHostname }),
};
