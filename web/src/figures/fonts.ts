import mono400 from "@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff?url";
import sans400 from "@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-400-normal.woff?url";
import sans600 from "@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-600-normal.woff?url";
import { coverage, woffToSfnt } from "./woff";

// The figure fonts (plan §8.3): IBM Plex Sans regular and semibold, and Plex Mono, the Latin subsets the app
// already ships. A figure is measured in these exact files (registered in the document under their family
// names), embedded in the SVG as data URLs, and handed to jsPDF as TrueType. Semibold is declared as the
// bold face: Graphviz writes <b> as font-weight="bold", and the app's emphasis is semibold.

export const SANS = "IBM Plex Sans";
export const MONO = "IBM Plex Mono";

export interface FigureFont {
  family: typeof SANS | typeof MONO;
  weight: "normal" | "bold";
  /** the file name jsPDF stores it under */
  file: string;
  woff: Uint8Array;
  ttf: Uint8Array;
  covers: Set<number>;
}

const FILES: { family: FigureFont["family"]; weight: FigureFont["weight"]; url: string; file: string }[] = [
  { family: SANS, weight: "normal", url: sans400, file: "IBMPlexSans-Regular.ttf" },
  { family: SANS, weight: "bold", url: sans600, file: "IBMPlexSans-SemiBold.ttf" },
  { family: MONO, weight: "normal", url: mono400, file: "IBMPlexMono-Regular.ttf" },
];

let fontsP: Promise<FigureFont[]> | null = null;

/** The figure fonts, loaded once and registered in the document. */
export function figureFonts(): Promise<FigureFont[]> {
  fontsP ??= Promise.all(
    FILES.map(async (f) => {
      const woff = new Uint8Array(await (await fetch(f.url)).arrayBuffer());
      const ttf = await woffToSfnt(woff);
      const face = new FontFace(f.family, woff as BufferSource, {
        weight: f.weight === "bold" ? "700" : "400",
      });
      await face.load();
      document.fonts.add(face);
      return { ...f, woff, ttf, covers: coverage(ttf) } satisfies FigureFont;
    }),
  );
  return fontsP;
}

export function base64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** The @font-face rules an exported SVG carries, so it draws in Plex wherever it is opened. */
export function fontFaceCss(fonts: FigureFont[]): string {
  return fonts
    .map(
      (f) =>
        `@font-face{font-family:"${f.family}";font-weight:${f.weight === "bold" ? 700 : 400};` +
        `src:url(data:font/woff;base64,${base64(f.woff)}) format("woff");}`,
    )
    .join("");
}

/** The family a figure uses in place of the app's (variable Plex Sans, or Plex Mono). */
export const figureFamily = (computed: string) => (/mono/i.test(computed) ? MONO : SANS);
export const figureWeight = (computed: string) => (Number(computed) >= 600 ? "bold" : "normal");
