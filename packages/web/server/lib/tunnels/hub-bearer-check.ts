import type { BearerRequest, RemoteClient } from '../client-auth/contracts.js';
import { HUB_CLIENT_KIND } from '../client-auth/hub-clients.js';

export type HubBearerCheck = (token: string, req: BearerRequest) => Promise<string | null>;

export const hubBearerCheck = (authenticate: (token: string, req: BearerRequest) => Promise<{ client?: RemoteClient } | null>): HubBearerCheck => async (token, req) => {
  const client = (await authenticate(token, req))?.client;
  return client?.clientKind === HUB_CLIENT_KIND ? client.id : null;
};
