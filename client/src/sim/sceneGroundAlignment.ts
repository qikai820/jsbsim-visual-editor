import { ArrowHelper, Box3, Group, MathUtils, Mesh } from 'three';
import { propertyAgeMs, STALE_MS, type ScenePose } from './flightSceneState';

const SETTLE_TIME_S = .25;
const SETTLE_TOLERANCE_M = .001;
const NEAR_GROUND_M = .3;

// Measure in the uncorrected body frame. The caller applies the result in world up.
function bottom(airframe: Group) {
  const bounds = new Box3();
  airframe.position.set(0, 0, 0);
  airframe.updateWorldMatrix(true, true);
  airframe.traverseVisible(object => {
    if (object instanceof Mesh && !(object.parent instanceof ArrowHelper)) bounds.expandByObject(object, true);
  });
  return bounds.min.y;
}

/** One per aircraft generation. Only the exterior mesh receives this offset. */
export class SceneGroundAlignment {
  private terrain?: number;
  private sampledAt = -Infinity;
  private candidate?: { since: number; correction: number };
  private referenceHeight = 0;
  private settledHeight?: number;
  private airborne = false;
  correction?: number;

  update(airframe: Group, pose: ScenePose, time: number, now: number, altitude: number,
    originAltitude: number, modelGround?: number): number {
    const frozen = pose.state === 'paused' || pose.state === 'stopped';
    const fresh = frozen || (pose.state === 'running' && now - pose.receivedAt < STALE_MS);
    const ground = pose.ground ?? (pose.agl == null ? undefined : pose.altitude - pose.agl);
    const measured = ground != null && (frozen || (propertyAgeMs(pose.groundSampleAt, now) ?? Infinity) < STALE_MS);
    if (fresh && measured) this.terrain = ground;
    const surface = this.terrain ?? modelGround;
    if (surface == null) return 0;

    const height = altitude - surface;
    const tilt = Math.max(Math.abs(pose.roll), Math.abs(pose.pitch));
    // JSBSim body +Z points down. Ground reaction covers both BOGEY and STRUCTURE contacts.
    const supported = pose.gearForce && now - pose.gearForce.at < STALE_MS
      ? pose.gearForce.lbs < -.001 : undefined;
    const stationary = fresh && height >= 0 && tilt < 20 && supported !== false
      && Math.abs(pose.verticalSpeed ?? 0) < .05 && Math.abs(pose.speed ?? 0) < .1;
    if (!stationary) {
      this.candidate = undefined;
      if (supported === false || height < 0 || !fresh) this.settledHeight = undefined;
      if (supported === false) this.airborne = true;
    } else if ((measured || this.terrain == null && modelGround != null)
      && (this.settledHeight == null || Math.abs(height - this.settledHeight) > SETTLE_TOLERANCE_M)
      && (frozen ? time !== this.sampledAt : time >= this.sampledAt + .05)) {
      this.sampledAt = time;
      const correction = surface - (bottom(airframe) + originAltitude);
      // Without contact telemetry never pull a previously airborne aircraft
      // down to the ground. A fresh support measurement can confirm tall gear.
      if (!Number.isFinite(correction) || (supported !== true &&
        (Math.abs(correction) > NEAR_GROUND_M || this.airborne && correction < 0))) {
        if (correction < -NEAR_GROUND_M) this.airborne = true;
        this.candidate = undefined;
      } else {
        if (!this.candidate || Math.abs(correction - this.candidate.correction) > SETTLE_TOLERANCE_M) {
          this.candidate = { since: time, correction };
        }
        if (frozen || time - this.candidate.since >= SETTLE_TIME_S) {
          this.correction = correction;
          this.settledHeight = this.referenceHeight = height;
          this.airborne = false;
          this.candidate = undefined;
        }
      }
    }
    if (height < 0 || this.correction == null) return 0;
    const rise = height - this.referenceHeight;
    return this.correction * (1 - MathUtils.smoothstep(rise, .03, Math.max(1, 2 * Math.abs(this.correction))))
      * (1 - MathUtils.smoothstep(tilt, 20, 45));
  }
}
