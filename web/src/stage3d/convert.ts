// MuJoCo → three.js, in one place (plan §3.3). MuJoCo is Z-up and writes quaternions as (w, x, y, z); three.js
// is Y-up and writes them as (x, y, z, w). The exported GLB has one root node rotated −90° about X, and every
// body is a direct child of it, so a body takes a recorded world pose unchanged: position (x, y, z) and
// quaternion (x, y, z, w). The recorder already writes that order; `mjQuat` converts anything else from MuJoCo.
// Overlays (labels, routes, outlines) live under the same root, in MuJoCo's coordinates.

/** The root's rotation as (x, y, z, w): −90° about X, so MuJoCo (x, y, z) shows at three.js (x, z, −y). */
export const ROOT_ROTATION = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2] as const;

/** A MuJoCo quaternion (w, x, y, z) in three.js order (x, y, z, w). */
export const mjQuat = (w: number, x: number, y: number, z: number): [number, number, number, number] => [
  x,
  y,
  z,
  w,
];

/** A point in MuJoCo's world frame as three.js's world sees it (what the root's rotation does). */
export const zUpToYUp = (x: number, y: number, z: number): [number, number, number] => [x, z, -y];

/** And back: a three.js world point (a click on the floor, say) in MuJoCo's frame. */
export const yUpToZUp = (x: number, y: number, z: number): [number, number, number] => [x, -z, y];
