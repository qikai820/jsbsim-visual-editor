import type { Px4Connection } from '../px4/connection';

export type HilScope = { instanceId: string; simulator: string; sessionId: number; hardwareUid: string };

export function checkHilScope(scope: HilScope, instance: number | string, link: Px4Connection | null) {
  if (Number(scope.instanceId) !== Number(instance) || !link?.alive || !link.hilEnabled ||
      link.armed !== false || link.expectedHost !== scope.simulator ||
      link.transport.sessionId !== scope.sessionId || !link.uid || link.uid !== scope.hardwareUid) {
    throw Error('HIL_SESSION_CHANGED: 实例、会话或飞控状态已变化');
  }
}
