import { z } from 'zod';

export const acpSetup = z.object({
  protocolVersion: z.literal(1),
  agentInfo: z.object({ version: z.string().optional() }).optional(),
  agentCapabilities: z.object({
    promptCapabilities: z.object({ image: z.boolean().optional() }).optional(),
    sessionCapabilities: z.object({ fork: z.record(z.string(), z.json()).optional() }).optional(),
    mcpCapabilities: z.object({ http: z.boolean().optional(), sse: z.boolean().optional() }).optional(),
  }).optional(),
});

export type AgyAcpSetup = z.infer<typeof acpSetup>;
export type AgyAcpImage = { type: 'image'; mimeType: string; data: string };

export const initializationRequest = { protocolVersion: 1, clientInfo: { name: 'OpenChamber', version: '1' } };

export const isAgyAcp126OrLater = (version: string | undefined): boolean => {
  const parts = /^(\d+)\.(\d+)\.(\d+)$/.exec(version ?? '');
  if (!parts) return false;
  const major = Number(parts[1]);
  const minor = Number(parts[2]);
  return major > 1 || major === 1 && (minor > 5 || minor === 5 && Number(parts[3]) >= 26);
};
