/** Whether this browser can draw the 3D stage: three.js needs WebGL 2 (plan §7.9: otherwise the 2D plan). */
export function webgl2Available(): boolean {
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2");
    const ok = !!gl;
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
    return ok;
  } catch {
    return false;
  }
}
