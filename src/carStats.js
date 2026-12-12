// Per-car stats (1..10) mapped onto the Jolt car's tuning. Upgrades add levels on top of the base stats.
// power: engine torque · grip: tyre grip · drift: how hard a drift bends the car's path, how big an angle
// it can hold and how little speed it scrubs · handling: how fast steering and drift-angle control respond.
export const STAT_KEYS = ['power', 'grip', 'drift', 'handling'];
export const MAX_STAT = 10;

export function applyUpgrades(stats, levels = {}) {
  const out = {};
  for (const k of STAT_KEYS) out[k] = Math.min(MAX_STAT, (stats[k] ?? 5) + (levels[k] ?? 0));
  return out;
}

/** stat 5 everywhere = the default JOLT_TUNING car */
export function statsToJolt(s) {
  if (!s) return {};
  const p = s.power ?? 5, g = s.grip ?? 5, d = s.drift ?? 5, h = s.handling ?? 5;
  return {
    engineTorque: 200 + 36 * p,
    muFront: 0.8 + 0.05 * g, muRear: 0.75 + 0.05 * g,
    driftTurn: 0.6 + 0.1 * d,
    maxDriftAngle: 0.55 + 0.04 * d,
    driftScrub: 0.22 - 0.02 * d,
    steerRate: 3.5 + 0.4 * h,
    driftYawResp: 5 + 0.6 * h,
    driftAngleGain: 3 + 0.4 * h,
  };
}
