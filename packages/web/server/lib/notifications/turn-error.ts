import { isNativeSessionId, NATIVE_PROVIDER_ANTIGRAVITY } from '../native-agents/ids.js';
import type { JsonValue } from './contracts.js';
import { isJsonObject, isString } from './inputs.js';
import type { NotificationTriggerEvent } from './runtime.js';

export const isAntigravityErrorStep = (event: NotificationTriggerEvent, sessionId: string | null) => {
  const step = event.properties?.info;
  return step?.finish === 'error' && step.providerID === NATIVE_PROVIDER_ANTIGRAVITY
    && event.properties?.turnEnded !== true && sessionId !== null && isNativeSessionId(sessionId);
};

export const turnErrorMessage = (error: JsonValue | undefined): string => {
  if (isString(error)) return error;
  if (!isJsonObject(error)) return '';
  if (isString(error.message)) return error.message;
  return isJsonObject(error.data) && isString(error.data.message) ? error.data.message : '';
};
