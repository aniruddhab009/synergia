import type { Caption } from "./bake";
import { base64, type FigureFont } from "./fonts";

// PDF (plan §8.3): svg2pdf.js draws the figure's SVG as vectors into a jsPDF page of the figure's own size,
// with the Plex TrueType fonts embedded. Both libraries load only when a PDF is asked for.

export async function toPdf(
  svg: SVGSVGElement,
  widthMm: number,
  heightMm: number,
  fonts: FigureFont[],
  cap: Caption,
): Promise<Uint8Array> {
  const [{ jsPDF }, { svg2pdf }] = await Promise.all([import("jspdf"), import("svg2pdf.js")]);
  const doc = new jsPDF({
    unit: "mm",
    format: [widthMm, heightMm],
    orientation: widthMm >= heightMm ? "landscape" : "portrait",
    compress: true,
  });
  for (const f of fonts) {
    doc.addFileToVFS(f.file, base64(f.ttf));
    doc.addFont(f.file, f.family, f.weight);
  }
  doc.setProperties({
    title: cap.title,
    subject: cap.caption,
    keywords: Object.entries(cap.meta)
      .map(([k, v]) => `${k}=${v}`)
      .join("; "),
    creator: "SYNERGIA",
  });
  await svg2pdf(svg, doc, { x: 0, y: 0, width: widthMm, height: heightMm });
  return new Uint8Array(doc.output("arraybuffer"));
}
