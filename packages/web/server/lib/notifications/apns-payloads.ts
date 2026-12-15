import { sealPushContent } from './push-seal.js';
import type { PushContent } from './push-seal.js';
import type { ApnsPayload } from './apns-runtime.js';

export interface DirectRequest {
  body: string;
  tag?: string | undefined;
  pushType: 'alert' | 'background';
}

const buildBody = (payload: ApnsPayload) => {
  const data = payload.data ?? {};
  return JSON.stringify({
    aps: {
      alert: {
        title: payload?.title,
        body: payload?.body,
      },
      badge: Number.isFinite(payload?.badge) && payload.badge !== undefined && payload.badge >= 0 ? Math.trunc(payload.badge) : undefined,
      sound: 'default',
      'thread-id': payload?.tag,
      'mutable-content': 1,
    },
    ...data,
  });
};

export const buildClearBody = ({ tags, badge }: { tags: string[]; badge: number | undefined }) => JSON.stringify({
  aps: { 'content-available': 1 },
  clear: tags.join(','),
  badge: Number.isFinite(badge) && badge !== undefined && badge >= 0 ? Math.trunc(badge) : undefined,
});

export const directAlertRequest = (payload: ApnsPayload): DirectRequest => ({
  body: buildBody(payload),
  tag: payload?.tag,
  pushType: 'alert',
});

export const withServerId = (payload: ApnsPayload, serverId: string): ApnsPayload => ({
  ...payload,
  data: { ...payload.data, serverId },
});

export const sealedPayloadFor = (payload: ApnsPayload, content: PushContent, pushKey: string) => ({
  ...payload,
  body: '',
  data: {
    ...payload?.data,
    enc: sealPushContent(pushKey, content),
  },
});
