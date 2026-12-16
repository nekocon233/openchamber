import { subscribeOpenchamberEvents } from '@/lib/openchamberEvents';
import type { ViewedNodePlan } from '@/lib/viewedNodePlan';

export type MobilePlan = { id: string; title: string; nodePlan?: ViewedNodePlan };

export const subscribeMobilePlanRequests = (open: (plan: MobilePlan) => void) => subscribeOpenchamberEvents((event) => {
  if (event.type !== 'plan-open-request') return;
  if (event.nodePlan && event.directory && event.sessionId) {
    open({
      id: event.planId, title: event.title,
      nodePlan: { ...event.nodePlan, directory: event.directory, sessionId: event.sessionId, title: event.title },
    });
    return;
  }
  open({ id: event.planId, title: event.title });
});
