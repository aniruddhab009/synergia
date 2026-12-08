// The 3D stage (plan §5.3, §7.9, Phase 2): the recorded run in its MuJoCo geometry, posed at the playhead.
// Lazy-loaded: three.js, React Three Fiber and drei stay out of the main bundle (§11.3).
//
// Linked like the 2D plan (direction C): the selected task's robot is labelled at full strength, its planned
// route dashed and its observed path solid; the places a live task uses are outlined in its robot's colour;
// nothing allocated after the playhead is drawn. Robot materials keep the model's own colours (Appendix C).

import { ContactShadows, Line, OrbitControls } from "@react-three/drei";
import { Canvas, type ThreeEvent, useFrame, useThree } from "@react-three/fiber";
import { type ComponentRef, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Color,
  type Group,
  LinearSRGBColorSpace,
  NeutralToneMapping,
  type Object3D,
  type PerspectiveCamera,
  PMREMGenerator,
  Vector3,
  type WebGLRenderer,
} from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { oklchToLinearSrgb, parseOklch } from "@/design/color";
import { cn } from "@/lib/cn";
import { kg, seconds } from "@/lib/format";
import { usePresent, useStroke } from "@/lib/present";
import { useTheme } from "@/lib/theme";
import { RobotTag } from "@/mission/RobotTag";
import { dashOf, ringAt, ringEnd } from "@/mission/rings";
import { useMission, useMissionStore, useRun } from "@/mission/store";
import { sampleInto, trail } from "@/replay/frames";
import type { Robot, Run } from "@/replay/run";
import { ROOT_ROTATION, zUpToYUp } from "./convert";
import { loadStageScene, type SceneManifest, type StageScene } from "./scene";
import { type Capture, registerStill, twoFrames } from "./still";

type V3 = [number, number, number];
type Preset = "overview" | "top" | `follow:${string}` | "custom";

const num2 = new Intl.NumberFormat("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** Labels float this far above a robot's base, in metres. */
const LABEL_Z = 1.35;
/** Routes and outlines sit this far above the floor, so the pads never hide them. */
const LIFT = 0.03;
const reducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/** A colour token as three.js wants it (the tokens are OKLCH, which three.js cannot parse). */
function tokenColor(style: CSSStyleDeclaration, name: string): Color {
  try {
    const [r, g, b] = oklchToLinearSrgb(parseOklch(style.getPropertyValue(name).trim()));
    return new Color().setRGB(r, g, b, LinearSRGBColorSpace);
  } catch {
    return new Color(0.7, 0.7, 0.7);
  }
}

/** The robot tokens, then ink (the commit's ring), as they resolve under `theme`. Read from a probe that
 *  carries the theme itself: during render the host has not yet been given the theme a still capture asks
 *  for (React commits the attribute after), so reading the host would cache the other theme's colours. */
function useTokenColors(el: HTMLElement | null, n: number, theme: string): { robots: Color[]; ink: Color } {
  return useMemo(() => {
    const probe = document.createElement("span");
    probe.dataset.theme = theme;
    probe.hidden = true;
    (el ?? document.body).append(probe);
    try {
      const style = getComputedStyle(probe);
      return {
        robots: Array.from({ length: Math.max(n, 6) }, (_, i) => tokenColor(style, `--robot-${i + 1}`)),
        ink: tokenColor(style, "--ink"),
      };
    } finally {
      probe.remove();
    }
  }, [el, n, theme]);
}

// ----------------------------------------------------------------------------------------- poses
/** Every recorded body follows the playhead: lerp for position, slerp for rotation, never across a break. */
function Poser({ scene }: { scene: StageScene }) {
  const run = useRun();
  const store = useMissionStore();
  const invalidate = useThree((s) => s.invalidate);
  const frames = run.frames;
  const nodes = useMemo(
    () => (frames ? frames.bodies.map((b) => scene.bodies.get(b) ?? null) : []),
    [frames, scene],
  );
  const buf = useMemo(() => new Float32Array((frames?.bodies.length ?? 0) * 7), [frames]);
  useEffect(() => {
    if (!frames) return;
    const apply = (t: number) => {
      if (!sampleInto(frames, t, buf)) return;
      nodes.forEach((node, k) => {
        if (!node) return;
        const o = k * 7;
        node.position.set(buf[o] as number, buf[o + 1] as number, buf[o + 2] as number);
        node.quaternion.set(
          buf[o + 3] as number,
          buf[o + 4] as number,
          buf[o + 5] as number,
          buf[o + 6] as number,
        );
      });
      invalidate();
    };
    apply(store.getState().t);
    return store.subscribe((s, p) => {
      if (s.t !== p.t) apply(s.t);
    });
  }, [frames, nodes, buf, store, invalidate]);
  return null;
}

// ----------------------------------------------------------------------------------------- camera
interface CameraPose {
  position: Vector3;
  target: Vector3;
}

function presetPose(manifest: SceneManifest, preset: Preset, scene: StageScene): CameraPose | null {
  const [cx = 0, cy = 0] = manifest.center;
  const ext = manifest.extent;
  if (preset === "overview") {
    const cam = manifest.cameras[0];
    if (cam)
      return {
        position: new Vector3(...zUpToYUp(...(cam.position as V3))),
        target: new Vector3(...zUpToYUp(...(cam.target as V3))),
      };
    return {
      position: new Vector3(...zUpToYUp(cx, cy - ext, ext)),
      target: new Vector3(...zUpToYUp(cx, cy, 0.3)),
    };
  }
  if (preset === "top")
    return {
      position: new Vector3(...zUpToYUp(cx, cy - 0.001, ext * 1.25)),
      target: new Vector3(...zUpToYUp(cx, cy, 0)),
    };
  if (preset.startsWith("follow:")) {
    const robot = manifest.robots.find((r) => r.id === preset.slice(7));
    const base = robot ? scene.bodies.get(robot.base) : undefined;
    if (!base) return null;
    const p = base.getWorldPosition(new Vector3());
    const target = p.clone().setY(0.5);
    return { position: target.clone().add(new Vector3(...zUpToYUp(0, -2.2, 1.5))), target };
  }
  return null;
}

/** Orbit controls, the presets, double-click to focus, and following a robot as it drives. */
function CameraRig({
  manifest,
  scene,
  preset,
  focusAt,
}: {
  manifest: SceneManifest;
  scene: StageScene;
  preset: Preset;
  focusAt: Vector3 | null;
}) {
  const controls = useRef<ComponentRef<typeof OrbitControls>>(null);
  const camera = useThree((s) => s.camera) as PerspectiveCamera;
  const invalidate = useThree((s) => s.invalidate);
  const tween = useRef<{ from: CameraPose; to: CameraPose; t0: number; dur: number } | null>(null);
  const placed = useRef(false);

  const go = useCallback(
    (to: CameraPose) => {
      const c = controls.current;
      if (!c) return;
      const from = { position: camera.position.clone(), target: c.target.clone() };
      const dur = placed.current && !reducedMotion() ? 0.45 : 0;
      placed.current = true;
      tween.current = { from, to, t0: performance.now(), dur };
      invalidate();
    },
    [camera, invalidate],
  );

  useEffect(() => {
    if (preset === "custom") return;
    const pose = presetPose(manifest, preset, scene);
    if (pose) go(pose);
  }, [preset, manifest, scene, go]);

  useEffect(() => {
    const c = controls.current;
    if (!focusAt || !c) return;
    const dir = camera.position.clone().sub(c.target);
    const dist = Math.min(Math.max(dir.length() * 0.55, 0.9), 3);
    go({ position: focusAt.clone().add(dir.normalize().multiplyScalar(dist)), target: focusAt.clone() });
  }, [focusAt, camera, go]);

  useFrame(() => {
    const c = controls.current;
    if (!c) return;
    const tw = tween.current;
    if (tw) {
      const k = tw.dur === 0 ? 1 : Math.min(1, (performance.now() - tw.t0) / (tw.dur * 1000));
      const e = 1 - (1 - k) ** 3;
      camera.position.lerpVectors(tw.from.position, tw.to.position, e);
      c.target.lerpVectors(tw.from.target, tw.to.target, e);
      c.update();
      if (k < 1) invalidate();
      else tween.current = null;
      return;
    }
    if (preset.startsWith("follow:")) {
      const robot = manifest.robots.find((r) => r.id === preset.slice(7));
      const base = robot ? scene.bodies.get(robot.base) : undefined;
      if (!base) return;
      const next = base.getWorldPosition(new Vector3()).setY(0.5);
      const delta = next.clone().sub(c.target);
      if (delta.lengthSq() > 1e-10) {
        camera.position.add(delta);
        c.target.copy(next);
        c.update();
      }
    }
  });

  return (
    <OrbitControls
      ref={controls}
      makeDefault
      enableDamping={false}
      maxPolarAngle={Math.PI * 0.49}
      minDistance={0.3}
      maxDistance={40}
    />
  );
}

// ----------------------------------------------------------------------------------------- overlays
/** What the linked task and the playhead say the scene shows, for the lines (in the canvas) and the labels
 *  (in the page) alike. Positions are in MuJoCo's world frame. */
function useLinked(run: Run) {
  const now = useMission((s) => s.t);
  const derived = useMission((s) => s.derived);
  const focus = useMission((s) => s.task);
  const v = run.view;
  const f = run.frames;
  const live = (id: string) => {
    const p = derived.tasks[id]?.phase;
    return p === "allocated" || p === "active";
  };
  const ft = focus ? run.task(focus) : undefined;
  const fState = focus ? derived.tasks[focus] : undefined;
  const winner = fState?.robot;
  const end = focus ? run.outcomeEvent(focus) : undefined;
  const start = focus ? run.startEvent(focus) : undefined;
  const taskOf = (robot: string) =>
    Object.entries(derived.tasks)
      .filter(([, st]) => st.robot === robot)
      .sort(([, a], [, b]) => (a.phase === "active" ? -1 : b.phase === "active" ? 1 : 0))[0]?.[0];
  const sampled = (t: number): Float32Array | null => {
    if (!f) return null;
    const buf = new Float32Array(f.bodies.length * 7);
    return sampleInto(f, t, buf) ? buf : null;
  };
  const atNow = sampled(now);
  const basePose = (r: Robot, buf: Float32Array | null = atNow): V3 | null => {
    const b = f ? run.body(`${r.id}/base_link`) : -1;
    if (buf && b >= 0) return [buf[b * 7] as number, buf[b * 7 + 1] as number, 0];
    return r.start.length >= 2 ? [r.start[0] as number, r.start[1] as number, 0] : null;
  };
  const objectAt = (id: string): V3 | null => {
    const b = f ? run.body(id) : -1;
    if (atNow && b >= 0)
      return [atNow[b * 7] as number, atNow[b * 7 + 1] as number, atNow[b * 7 + 2] as number];
    const pl = v.objects[id]?.start ? v.places[v.objects[id]?.start as string] : undefined;
    return pl ? [pl.x, pl.y, 0.05] : null;
  };
  // live tasks: allocated and not finished at the playhead; never one allocated later (no future leaks)
  const routes = Object.keys(derived.tasks)
    .filter((id) => live(id))
    .map((id) => {
      const tk = run.task(id);
      const robot = derived.tasks[id]?.robot ?? "";
      const a = tk ? v.places[tk.src] : undefined;
      const b = tk ? v.places[tk.dst] : undefined;
      return tk && a && b ? { id, robot, a, b } : null;
    })
    .filter((r): r is NonNullable<typeof r> => r !== null);
  const carry = (() => {
    if (!ft || !live(ft.id)) return null;
    const a = v.places[ft.src];
    const b = v.places[ft.dst];
    if (!a || !b) return null;
    return {
      mid: [(a.x + b.x) / 2, (a.y + b.y) / 2, LIFT] as V3,
      label: `${num2.format(Math.hypot(b.x - a.x, b.y - a.y))} m, carry`,
    };
  })();
  return {
    now,
    derived,
    focus,
    ft,
    fState,
    winner,
    end,
    start,
    taskOf,
    sampled,
    atNow,
    basePose,
    objectAt,
    routes,
    carry,
  };
}

/** Lines over the floor, in MuJoCo's coordinates (under the same root rotation as the model): planned routes
 *  dashed, the linked robot's observed path solid, and the places each live task uses outlined in its robot's
 *  colour (derived from the allocation: reservations themselves are not recorded in this build). */
function Overlays({ run, colors, ink }: { run: Run; colors: Color[]; ink: Color }) {
  const L = useLinked(run);
  const k = useStroke();
  const f = run.frames;
  const colorOf = (robot: string) => colors[run.n(robot) - 1] ?? colors[0] ?? new Color(0.7, 0.7, 0.7);
  const square = (x: number, y: number, h: number): V3[] => [
    [x - h, y - h, LIFT],
    [x + h, y - h, LIFT],
    [x + h, y + h, LIFT],
    [x - h, y + h, LIFT],
    [x - h, y - h, LIFT],
  ];
  const observed = (() => {
    const { ft, winner, start, end, now } = L;
    if (!f || !ft || !winner || !start || (start.t ?? 0) >= now) return null;
    const pts = trail(f, run.body(`${winner}/base_link`), start.t ?? 0, Math.min(now, end?.t ?? now));
    return pts.length >= 2 ? pts.map(([x, y]) => [x, y, LIFT] as V3) : null;
  })();

  return (
    <group quaternion={[...ROOT_ROTATION]}>
      {L.routes.map(({ id, robot, a, b }) => {
        const mine = id === L.focus;
        // the linked task's route starts where its robot stood when the task began (or stands now, before)
        const wr = mine && L.winner ? run.robot(L.winner) : undefined;
        const begun = L.start && (L.start.t ?? 0) <= L.now;
        const from = wr ? L.basePose(wr, begun ? L.sampled(L.start?.t ?? 0) : L.atNow) : null;
        const pts: V3[] = [
          ...(from ? [[from[0], from[1], LIFT] as V3] : []),
          [a.x, a.y, LIFT],
          [b.x, b.y, LIFT],
        ];
        const quiet = !!L.focus && !mine;
        return (
          <group key={id}>
            <Line
              points={pts}
              color={colorOf(robot)}
              lineWidth={(mine ? 2.5 : 1.75) * k}
              dashed
              dashSize={0.14}
              gapSize={0.1}
              transparent
              opacity={quiet ? 0.3 : 0.75}
            />
            {[a, b].map((p) => (
              <Line
                key={p.id}
                points={square(p.x, p.y, 0.8 * p.radius + 0.05)}
                color={colorOf(robot)}
                lineWidth={(mine ? 2 : 1.25) * k}
                transparent
                opacity={quiet ? 0.3 : 0.8}
              />
            ))}
          </group>
        );
      })}
      {observed && L.winner ? <Line points={observed} color={colorOf(L.winner)} lineWidth={3.5 * k} /> : null}
      <Rings3D
        centre={(id, t) => {
          const r = run.robot(id);
          return r ? L.basePose(r, L.sampled(t)) : null;
        }}
        colorOf={colorOf}
        ink={ink}
      />
    </group>
  );
}

/** One ring's outline: the unit circle, drawn on the floor and scaled to its radius. */
const CIRCLE: V3[] = Array.from({ length: 97 }, (_, i) => {
  const a = (i / 96) * 2 * Math.PI;
  return [Math.cos(a), Math.sin(a), 0];
});
/** A robot base's radius, and how far a message ring spreads past it, in metres. */
const RING_FOOT = 0.35;
const RING_SPREAD = 0.95;
const RING_MARGIN = 0.45;

/** A message type's dash and gap on the floor, in metres (solid: null). The 3D line has one dash and one gap,
 *  so a status report's dash-dot is a long dash here. */
function dash3d(type: string): [number, number] | null {
  const d = dashOf(type);
  if (!d) return null;
  if (type === "ENDORSE") return [0.012, 0.07];
  if (type === "STATUS") return [0.24, 0.08];
  return [(d[0] ?? 2) * 0.03, (d[1] ?? 2) * 0.03];
}

/** The broadcast rings on the 3D floor (plan §5.4): the 2D view's rings, in metres, each where its message was
 *  sent (the robots' poses at the record's time). They animate in place;
 *  the scene is drawn on demand, so each frame of a ring asks for the next while one is in flight. */
function Rings3D({
  centre,
  colorOf,
  ink,
}: {
  centre: (robot: string, t: number) => V3 | null;
  colorOf: (robot: string) => Color;
  ink: Color;
}) {
  const rings = useMission((s) => s.rings);
  const k = useStroke();
  const invalidate = useThree((s) => s.invalidate);
  const calm = useMemo(reducedMotion, []);
  const objs = useRef(new Map<number, { g: Group; line: ComponentRef<typeof Line> }>());

  useEffect(() => {
    if (rings.length) invalidate();
  }, [rings, invalidate]);

  // where each ring sits and how big it is when full, from the robots at the playhead
  const placed = rings.map((r) => {
    if (r.kind === "commit") {
      const ps = r.robots.map((id) => centre(id, r.t)).filter((p): p is V3 => p !== null);
      if (!ps.length) return null;
      const cx = ps.reduce((a, p) => a + p[0], 0) / ps.length;
      const cy = ps.reduce((a, p) => a + p[1], 0) / ps.length;
      const R = Math.max(...ps.map(([x, y]) => Math.hypot(x - cx, y - cy))) + RING_FOOT + RING_MARGIN;
      return { r, at: [cx, cy, LIFT + 0.01] as V3, size: (g: number) => R * g, color: ink };
    }
    const sender = r.robots[0] ?? "";
    const c = centre(sender, r.t);
    if (!c) return null;
    return {
      r,
      at: [c[0], c[1], LIFT + 0.01] as V3,
      size: (g: number) => RING_FOOT + g * RING_SPREAD,
      color: colorOf(sender),
    };
  });

  useFrame(() => {
    const now = performance.now();
    let flying = false;
    for (const p of placed) {
      if (!p) continue;
      const o = objs.current.get(p.r.id);
      if (ringEnd(p.r) > now) flying = true;
      if (!o) continue;
      const st = ringAt(p.r, now, calm);
      o.g.visible = !!st;
      if (!st) continue;
      const size = Math.max(0.01, p.size(st.grow));
      o.g.scale.setScalar(size);
      const m = o.line.material as { opacity: number; dashScale: number };
      m.opacity = st.alpha;
      m.dashScale = size; // the circle is a unit circle: keep its dashes a fixed length on the floor
    }
    if (flying) invalidate();
  });

  return (
    <>
      {placed.map((p) => {
        if (!p) return null;
        const d = dash3d(p.r.type);
        return (
          <group
            key={p.r.id}
            position={p.at}
            visible={false}
            ref={(g) => {
              const line = g?.children[0] as ComponentRef<typeof Line> | undefined;
              if (g && line) objs.current.set(p.r.id, { g, line });
              else objs.current.delete(p.r.id);
            }}
          >
            <Line
              points={CIRCLE}
              color={p.color}
              lineWidth={(p.r.kind === "commit" ? 2.5 : 2) * k}
              transparent
              opacity={0}
              depthWrite={false}
              dashed={!!d}
              dashSize={d?.[0] ?? 1}
              gapSize={d?.[1] ?? 0}
            />
          </group>
        );
      })}
    </>
  );
}

/** Label elements, each anchored to a point of the scene (MuJoCo's frame). */
type Anchors = Map<string, { el: HTMLElement; p: V3 }>;

/** Places every label at its anchor's screen position, each frame the scene is drawn (after the camera moved).
 *  A label whose anchor is behind the camera or off the stage is hidden. */
function Projector({ anchors }: { anchors: { current: Anchors } }) {
  const camera = useThree((s) => s.camera);
  const size = useThree((s) => s.size);
  const v = useMemo(() => new Vector3(), []);
  useFrame(() => {
    for (const { el, p } of anchors.current.values()) {
      v.set(...zUpToYUp(...p)).project(camera);
      const on = v.z > -1 && v.z < 1 && Math.abs(v.x) <= 1.05 && Math.abs(v.y) <= 1.05;
      el.hidden = !on;
      if (on)
        el.style.transform = `translate3d(${((v.x + 1) / 2) * size.width}px, ${((1 - v.y) / 2) * size.height}px, 0)`;
    }
  });
  return null;
}

/** The labels over the scene, in the page (not the canvas): place names, the linked object and target, the
 *  carry distance, and each robot's tag, which selects its task. On opaque backings; text never fades (C4). */
function Labels({
  run,
  close,
  anchors,
  redraw,
}: {
  run: Run;
  close: boolean;
  anchors: { current: Anchors };
  redraw: () => void;
}) {
  const L = useLinked(run);
  const select = useMission((s) => s.select);
  const present = usePresent();
  const v = run.view;
  const els = useRef(new Map<string, HTMLElement>());
  const items: { id: string; p: V3; node: React.ReactNode; click?: boolean }[] = [];

  for (const pl of Object.values(v.places)) {
    const target = L.ft?.dst === pl.id;
    // close up (following a robot) a floor label would float over the robots: only the linked ones stay
    if (close && !target && L.ft?.src !== pl.id) continue;
    items.push({
      id: `place:${pl.id}`,
      p: [pl.x, pl.y, 0],
      node: (
        <span
          data-avoid
          data-linked={target || undefined}
          className={cn(
            "block translate-y-2 -translate-x-1/2 rounded px-1.5 py-px text-xs whitespace-nowrap",
            target ? "bg-ink font-medium text-page" : "bg-page",
            !target && (L.ft?.src === pl.id ? "text-muted" : "text-faint"),
          )}
        >
          {target ? `Target: ${pl.label}` : pl.label}
        </span>
      ),
    });
  }
  const obj = L.ft ? L.objectAt(L.ft.object) : null;
  if (L.ft && obj)
    items.push({
      id: "object",
      p: [obj[0], obj[1], obj[2] + 0.12],
      node: (
        <span
          data-avoid
          data-linked
          className="block -translate-x-1/2 -translate-y-full rounded bg-page px-1.5 py-px text-xs font-medium whitespace-nowrap text-ink"
        >
          {run.objectLabel(L.ft.object)}{" "}
          <span className="font-normal text-faint">{kg(v.objects[L.ft.object]?.mass_kg ?? 0)}</span>
        </span>
      ),
    });
  if (L.carry)
    items.push({
      id: "carry",
      p: L.carry.mid,
      node: (
        <span
          data-avoid
          className="block -translate-x-1/2 -translate-y-1/2 rounded bg-page px-1.5 py-px text-xs whitespace-nowrap text-faint tnum"
        >
          {L.carry.label}
        </span>
      ),
    });
  for (const r of v.team) {
    const p = L.basePose(r);
    if (!p) continue;
    const on = L.winner === r.id;
    const active = on && L.focus && L.fState?.phase === "active";
    items.push({
      id: `robot:${r.id}`,
      p: [p[0], p[1], LABEL_Z],
      click: true,
      node: (
        <RobotTag
          robot={r}
          linked={on}
          quiet={!!L.focus}
          own={L.taskOf(r.id)}
          focus={L.focus}
          progress={active && L.end ? { now: L.now, end: L.end.t ?? 0 } : undefined}
          onSelect={select}
          className="-translate-x-1/2 -translate-y-full"
        />
      ),
    });
  }

  // hand the anchors to the projector after every render, then ask for a frame
  useLayoutEffect(() => {
    const next: Anchors = new Map();
    for (const it of items) {
      const el = els.current.get(it.id);
      if (el) next.set(it.id, { el, p: it.p });
    }
    anchors.current = next;
    redraw();
  });

  return (
    <div data-labels className="pointer-events-none absolute inset-0 overflow-hidden">
      {items.map((it) => (
        <div
          key={it.id}
          ref={(el) => {
            if (el) els.current.set(it.id, el);
            else els.current.delete(it.id);
          }}
          hidden
          className={cn("absolute top-0 left-0", it.click && "pointer-events-auto")}
        >
          {/* projector mode: the type step takes 12 px to 14, the zoom the rest of the way to 1.4× (§5.2) */}
          {present ? <div style={{ zoom: 1.2 }}>{it.node}</div> : it.node}
        </div>
      ))}
    </div>
  );
}

// ----------------------------------------------------------------------------------------- the world
function Lights({ manifest }: { manifest: SceneManifest }) {
  const gl = useThree((s) => s.gl) as WebGLRenderer;
  const scene = useThree((s) => s.scene);
  useEffect(() => {
    const pmrem = new PMREMGenerator(gl);
    const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = env;
    scene.environmentIntensity = 0.55;
    pmrem.dispose();
    return () => {
      scene.environment = null;
      env.dispose();
    };
  }, [gl, scene]);
  const [cx = 0, cy = 0] = manifest.center;
  const [x, , z] = zUpToYUp(cx, cy, 0);
  return (
    <>
      <directionalLight position={[x + 3, 7, z + 4]} intensity={2.2} />
      <ContactShadows
        position={[x, 0.004, z]}
        scale={manifest.extent * 2.2}
        resolution={1024}
        blur={2.2}
        far={1.6}
        opacity={0.5}
      />
    </>
  );
}

/** Frame times and what each frame draws (all passes: the contact-shadow pass and the scene), for the §11.3
 *  measurement: ?perf on the URL draws continuously and shows median fps, p95 frame time, draw calls and
 *  triangles. Measure in a foreground window: a hidden tab is throttled. */
function Perf({ onStats }: { onStats: (s: PerfStats) => void }) {
  const gl = useThree((s) => s.gl);
  const dts = useRef<number[]>([]);
  const last = useRef(0);
  useEffect(() => {
    gl.info.autoReset = false;
    return () => {
      gl.info.autoReset = true;
    };
  }, [gl]);
  useFrame((_, dt) => {
    const calls = gl.info.render.calls;
    const triangles = gl.info.render.triangles;
    gl.info.reset();
    const a = dts.current;
    a.push(dt * 1000);
    if (a.length > 600) a.shift();
    const now = performance.now();
    if (now - last.current < 500 || a.length < 30) return;
    last.current = now;
    const s = [...a].sort((p, q) => p - q);
    const med = s[Math.floor(s.length / 2)] as number;
    onStats({ fps: 1000 / med, p95: s[Math.floor(s.length * 0.95)] as number, calls, triangles });
  });
  return null;
}

interface PerfStats {
  fps: number;
  p95: number;
  calls: number;
  triangles: number;
}

declare global {
  interface Window {
    /** development and ?debug3d only: what the Playwright landmark check reads */
    __stage3d?: {
      bodies: number;
      sites(): Record<string, V3>;
      info(): { calls: number; triangles: number };
      perf?: PerfStats;
    };
  }
}

function Debug({ scene }: { scene: StageScene }) {
  const gl = useThree((s) => s.gl);
  useEffect(() => {
    const on = import.meta.env.DEV || new URLSearchParams(window.location.search).has("debug3d");
    if (!on) return;
    window.__stage3d = {
      bodies: scene.bodies.size,
      sites: () =>
        Object.fromEntries(
          [...scene.sites].map(([k, o]) => [k, o.getWorldPosition(new Vector3()).toArray() as V3]),
        ),
      info: () => ({ calls: gl.info.render.calls, triangles: gl.info.render.triangles }),
    };
    return () => {
      window.__stage3d = undefined;
    };
  }, [scene, gl]);
  return null;
}

/** Registers the stage's still capture for report figures (plan §8.3): the light theme, one render at the
 *  asked pixel ratio, read back at once (the drawing buffer is not preserved), then the labels as they stand. */
function Still({ host, setLight }: { host: HTMLElement | null; setLight(on: boolean): void }) {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const camera = useThree((s) => s.camera);
  const size = useThree((s) => s.size);
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => {
    if (!host) return;
    const capture: Capture = async (scale, build) => {
      setLight(true);
      try {
        await twoFrames();
        invalidate();
        await twoFrames();
        const prev = gl.getPixelRatio();
        let image: string;
        gl.setPixelRatio(scale);
        try {
          gl.render(scene, camera);
          image = gl.domElement.toDataURL("image/png");
        } finally {
          gl.setPixelRatio(prev);
        }
        const layer = host.querySelector("[data-labels]");
        const labels = [...(layer?.children ?? [])].filter(
          (e): e is HTMLElement => e instanceof HTMLElement && !e.hidden,
        );
        return await build({
          image,
          width: size.width,
          height: size.height,
          origin: host.getBoundingClientRect(),
          labels,
        });
      } finally {
        setLight(false);
        invalidate();
      }
    };
    registerStill(capture);
    return () => registerStill(null);
  }, [host, gl, scene, camera, size, invalidate, setLight]);
  return null;
}

/** Ready once the first frame is drawn and the labels have their places (the peek is placed around them). */
function Ready({ onReady }: { onReady(): void }) {
  const done = useRef(false);
  const invalidate = useThree((s) => s.invalidate);
  useFrame(() => {
    if (done.current) return;
    done.current = true;
    invalidate();
    setTimeout(onReady, 0);
  });
  return null;
}

// ----------------------------------------------------------------------------------------- the stage
export interface Stage3DProps {
  width: number;
  height: number;
  manifest: SceneManifest;
  /** the scene is loaded and drawn */
  onReady(): void;
  /** it cannot be shown: the stage falls back to the 2D plan and says why */
  onFail(reason: string): void;
}

export default function Stage3D({ width, height, manifest, onReady, onFail }: Stage3DProps) {
  const run = useRun();
  const focus = useMission((s) => s.task);
  const select = useMission((s) => s.select);
  const derived = useMission((s) => s.derived);
  const now = useMission((s) => s.t);
  const [scene, setScene] = useState<StageScene | null>(null);
  const [preset, setPreset] = useState<Preset>("overview");
  const [focusAt, setFocusAt] = useState<Vector3 | null>(null);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [stats, setStats] = useState<PerfStats | null>(null);
  const anchors = useRef<Anchors>(new Map());
  const redrawRef = useRef<() => void>(() => {});
  const redraw = useCallback(() => redrawRef.current(), []);
  // react-three-fiber forces a canvas's context lost when it disposes it, after this stage has gone: that
  // loss is not a failure, and reporting it would mark 3D unavailable for the stage that replaced this one
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);
  const perf = useMemo(() => new URLSearchParams(window.location.search).has("perf"), []);
  const theme = useTheme();
  const [light, setLight] = useState(false);
  const colors = useTokenColors(host, run.view.team.length, light ? "light" : theme);

  useEffect(() => {
    const ac = new AbortController();
    let made: StageScene | null = null;
    loadStageScene(manifest, ac.signal).then(
      (s) => {
        made = s;
        if (ac.signal.aborted) s.dispose();
        else setScene(s);
      },
      (e: unknown) => {
        if (!ac.signal.aborted) onFail(e instanceof Error ? e.message : "The 3D model could not be loaded.");
      },
    );
    return () => {
      ac.abort();
      made?.dispose();
    };
  }, [manifest, onFail]);

  useEffect(() => {
    if (perf && stats && window.__stage3d) window.__stage3d.perf = stats;
  }, [perf, stats]);

  const robotOf = (o: Object3D | null): string | undefined => {
    for (let x = o; x; x = x.parent) {
      const b = x.userData.body as string | undefined;
      if (b) return run.view.team.find((r) => b.startsWith(`${r.id}/`))?.id;
    }
    return undefined;
  };
  const taskOf = (robot: string) =>
    Object.entries(derived.tasks)
      .filter(([, st]) => st.robot === robot)
      .sort(([, a], [, b]) => (a.phase === "active" ? -1 : b.phase === "active" ? 1 : 0))[0]?.[0];

  const onClick = (e: ThreeEvent<MouseEvent>) => {
    if (e.delta > 4) return; // a drag that orbited the camera, not a click
    e.stopPropagation();
    const robot = robotOf(e.object);
    const own = robot ? taskOf(robot) : undefined;
    if (own) select(own === focus ? undefined : own);
  };
  const onDoubleClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    setPreset("custom");
    setFocusAt(e.point.clone());
  };
  const onHover = (e: ThreeEvent<PointerEvent>) => {
    const robot = robotOf(e.object);
    (e.nativeEvent.target as HTMLElement).style.cursor = robot && taskOf(robot) ? "pointer" : "";
  };

  const routes = Object.keys(derived.tasks).filter((id) => {
    const p = derived.tasks[id]?.phase;
    return p === "allocated" || p === "active";
  });
  const describe = [
    `3D stage at ${seconds(now)}.`,
    ...run.view.team.map((r) => {
      const tk = taskOf(r.id);
      const st = tk ? derived.tasks[tk] : undefined;
      return `${r.id}: ${st ? `${tk} ${st.phase}` : "no task"}.`;
    }),
  ].join(" ");

  const presets: { id: Preset; label: string }[] = [
    { id: "overview", label: "Overview" },
    { id: "top", label: "Top" },
    ...manifest.robots.map((r) => ({ id: `follow:${r.id}` as Preset, label: `Follow ${r.id}` })),
  ];

  return (
    <div
      ref={setHost}
      className="absolute inset-0"
      data-stage3d={scene ? "ready" : "loading"}
      data-theme={light ? "light" : undefined}
    >
      <div className="sr-only">
        <p>{describe}</p>
        <ul>
          {routes.map((id) => {
            const tk = run.task(id);
            return (
              <li key={id} data-route={id}>
                Planned route of {id} for {derived.tasks[id]?.robot}: {tk ? run.placeLabel(tk.src) : ""} to{" "}
                {tk ? run.placeLabel(tk.dst) : ""}
              </li>
            );
          })}
        </ul>
      </div>
      {scene ? (
        <Canvas
          aria-hidden="true"
          frameloop={perf ? "always" : "demand"}
          dpr={[1, 2]}
          gl={{ antialias: true, alpha: true, powerPreference: "high-performance" }}
          camera={{ fov: manifest.cameras[0]?.fov ?? 50, near: 0.05, far: 200 }}
          style={{ width, height }}
          onCreated={({ gl, invalidate }) => {
            redrawRef.current = () => invalidate();
            gl.toneMapping = NeutralToneMapping;
            gl.domElement.addEventListener("webglcontextlost", (ev) => {
              if (gone.current) return;
              ev.preventDefault();
              onFail("The graphics context was lost.");
            });
          }}
        >
          {/* biome-ignore lint/a11y/noStaticElementInteractions: a three.js object, not a DOM element; each robot is also selectable from its label */}
          <primitive
            object={scene.root}
            onClick={onClick}
            onDoubleClick={onDoubleClick}
            onPointerMove={onHover}
          />
          <Poser scene={scene} />
          <Lights manifest={manifest} />
          <Overlays run={run} colors={colors.robots} ink={colors.ink} />
          <Projector anchors={anchors} />
          <CameraRig manifest={manifest} scene={scene} preset={preset} focusAt={focusAt} />
          <Debug scene={scene} />
          <Ready onReady={onReady} />
          <Still host={host} setLight={setLight} />
          {perf ? <Perf onStats={setStats} /> : null}
        </Canvas>
      ) : null}

      {scene ? (
        <Labels run={run} close={preset.startsWith("follow:")} anchors={anchors} redraw={redraw} />
      ) : null}

      {scene ? (
        <fieldset
          data-avoid
          className="absolute top-[7px] right-3 z-[1] flex rounded-[7px] border border-rule bg-panel p-0.5 text-xs"
        >
          <legend className="sr-only">Camera</legend>
          {presets.map((p) => (
            <button
              key={p.id}
              type="button"
              aria-pressed={preset === p.id}
              onClick={() => {
                setFocusAt(null);
                setPreset(p.id);
              }}
              className={cn(
                "h-6 rounded-[5px] px-2.5 transition-colors duration-[120ms]",
                preset === p.id ? "bg-raised font-medium text-ink" : "text-muted hover:text-ink",
              )}
            >
              {p.label}
            </button>
          ))}
        </fieldset>
      ) : null}

      {perf && stats ? (
        <p
          data-avoid
          className="absolute right-3 bottom-3 z-[1] rounded-md bg-panel px-2 py-1 text-xs text-muted tnum"
        >
          {stats.fps.toFixed(0)} fps median · p95 {stats.p95.toFixed(1)} ms · {stats.calls} draw calls ·{" "}
          {(stats.triangles / 1000).toFixed(0)}k triangles
        </p>
      ) : null}
    </div>
  );
}
