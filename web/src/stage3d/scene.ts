// The 3D stage's scene graph (plan §3.3): the exported GLB (meshes, one node per MuJoCo body under one Z-up→Y-up
// root) plus the manifest's primitive geoms, built here with three.js primitives so they stay smooth.

import {
  BoxGeometry,
  type BufferGeometry,
  CanvasTexture,
  CapsuleGeometry,
  CylinderGeometry,
  LinearMipmapLinearFilter,
  type Material,
  Mesh,
  MeshStandardMaterial,
  NearestFilter,
  type Object3D,
  PlaneGeometry,
  RepeatWrapping,
  SphereGeometry,
  SRGBColorSpace,
  type Texture,
} from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import type { components } from "@/api/schema";

export type SceneManifest = components["schemas"]["SceneManifest"];
type Primitive = components["schemas"]["Primitive"];

export interface StageScene {
  /** the GLB's root node: rotated −90° about X, every body its direct child */
  root: Object3D;
  /** MuJoCo body name → its node (three.js strips "/" from node names, so the exact name is in userData.body) */
  bodies: Map<string, Object3D>;
  /** MuJoCo site name → its (empty) node, for the landmark check */
  sites: Map<string, Object3D>;
  /** triangles drawn: GLB meshes plus the primitives built here */
  triangles: number;
  dispose(): void;
}

/** MuJoCo's infinite plane (size 0) drawn this large, in metres. */
const INFINITE_PLANE = 40;

/** MuJoCo's builtin checker: 2 × 2 squares per texture repeat. */
function checkerTexture(c: NonNullable<Primitive["checker"]>): Texture {
  const canvas = document.createElement("canvas");
  canvas.width = 2;
  canvas.height = 2;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const css = (v: number[]) =>
      `rgb(${v.map((x) => Math.round(Math.min(1, Math.max(0, x)) * 255)).join(" ")})`;
    ctx.fillStyle = css(c.a);
    ctx.fillRect(0, 0, 2, 2);
    ctx.fillStyle = css(c.b);
    ctx.fillRect(1, 0, 1, 1);
    ctx.fillRect(0, 1, 1, 1);
  }
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.magFilter = NearestFilter;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.anisotropy = 8;
  tex.repeat.set(c.repeat[0] ?? 1, c.repeat[1] ?? 1);
  return tex;
}

/** One primitive geom in its body's frame (MuJoCo axes: three.js's cylinder and capsule run along Y, MuJoCo's
 *  along Z, so their geometry turns a quarter about X). */
export function primitiveMesh(p: Primitive): Mesh {
  const [a = 0, b = 0, c = 0] = p.size;
  let geo: BufferGeometry;
  switch (p.type) {
    case "box":
      geo = new BoxGeometry(2 * a, 2 * b, 2 * c);
      break;
    case "sphere":
      geo = new SphereGeometry(a, 32, 16);
      break;
    case "ellipsoid":
      geo = new SphereGeometry(1, 32, 16).scale(a, b, c);
      break;
    case "cylinder":
      geo = new CylinderGeometry(a, a, 2 * b, 40).rotateX(Math.PI / 2);
      break;
    case "capsule":
      geo = new CapsuleGeometry(a, 2 * b, 8, 24).rotateX(Math.PI / 2);
      break;
    default:
      geo = new PlaneGeometry(a > 0 ? 2 * a : INFINITE_PLANE, b > 0 ? 2 * b : INFINITE_PLANE);
  }
  const [r = 1, g = 1, bl = 1, alpha = 1] = p.rgba;
  const mat = new MeshStandardMaterial({ roughness: 0.65, metalness: 0 });
  mat.color.setRGB(r, g, bl, SRGBColorSpace);
  if (alpha < 1) {
    mat.transparent = true;
    mat.opacity = alpha;
  }
  if (p.type === "plane" && p.checker) mat.map = checkerTexture(p.checker);
  const mesh = new Mesh(geo, mat);
  mesh.name = p.name;
  mesh.position.set(p.pos[0] ?? 0, p.pos[1] ?? 0, p.pos[2] ?? 0);
  mesh.quaternion.set(p.quat[0] ?? 0, p.quat[1] ?? 0, p.quat[2] ?? 0, p.quat[3] ?? 1);
  mesh.receiveShadow = p.type === "plane";
  mesh.userData.primitive = p.type;
  return mesh;
}

const trianglesOf = (geo: BufferGeometry) =>
  Math.floor((geo.index ? geo.index.count : (geo.getAttribute("position")?.count ?? 0)) / 3);

/** Fetch and assemble the scene. Throws, in plain words, when the GLB is missing or does not match its
 *  manifest (every manifest body must resolve to exactly one node). */
export async function loadStageScene(manifest: SceneManifest, signal?: AbortSignal): Promise<StageScene> {
  const res = await fetch(manifest.glb, { signal });
  if (!res.ok) throw new Error(`The 3D model could not be fetched (HTTP ${res.status}).`);
  const gltf = await new GLTFLoader().parseAsync(await res.arrayBuffer(), "");
  const root = gltf.scene.children[0];
  if (!root) throw new Error("The 3D model is empty.");
  root.removeFromParent();

  const bodies = new Map<string, Object3D>();
  const sites = new Map<string, Object3D>();
  for (const node of root.children) {
    const name = node.userData.body as string | undefined;
    if (name === undefined) continue;
    if (bodies.has(name)) throw new Error(`The 3D model has body ${name} twice.`);
    bodies.set(name, node);
    node.traverse((o) => {
      const site = o.userData.site as string | undefined;
      if (site !== undefined) sites.set(site, o);
    });
  }
  const missing = manifest.bodies.filter((b) => !bodies.has(b.name)).map((b) => b.name);
  if (missing.length) throw new Error(`The 3D model has no node for ${missing.slice(0, 3).join(", ")}.`);

  for (const b of manifest.bodies) {
    const node = bodies.get(b.name) as Object3D;
    for (const p of b.primitives) node.add(primitiveMesh(p));
  }

  let triangles = 0;
  root.traverse((o) => {
    if (o instanceof Mesh) triangles += trianglesOf(o.geometry as BufferGeometry);
  });

  return {
    root,
    bodies,
    sites,
    triangles,
    dispose() {
      root.traverse((o) => {
        if (!(o instanceof Mesh)) return;
        (o.geometry as BufferGeometry).dispose();
        const mats = (Array.isArray(o.material) ? o.material : [o.material]) as Material[];
        for (const m of mats) {
          (m as MeshStandardMaterial).map?.dispose();
          m.dispose();
        }
      });
    },
  };
}
