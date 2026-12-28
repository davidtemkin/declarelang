// engine/theme-face — the theme's text face (style.md Part V.1): what a run of text takes when its
// region provides no face of its own. The face (`fontSize`, `fontWeight`, `fontFamily`, `textColor`,
// `letterSpacing`) set on a container still wins, for that region; where nothing sets it, the theme
// in force answers from the run's text role (`Text.textRole`: body, the default, or title, heading,
// label, caption), so text follows the theme, the person's text size and the device.

import { themeAbove, sharedAt, systemText } from "./provide.js";
import { value } from "./values.js";
import { handleOf } from "./objects.js";
import type { Handle } from "./store.js";

const ROLE_PART: Readonly<Record<string, string>> = { title: "Title", heading: "Heading", body: "Body", label: "Label", caption: "Caption" };

/** The theme's value for face `name` at `h`, in its text role (a Text's, `hasRole`; else body), or undefined (no theme, or a
 *  name the theme does not answer). Tracked, as any read of the theme is. A run's measured face
 *  (its family, size and weight) is the theme's one `Face` for the role, read whole; its color is
 *  read apart, so a color changing measures nothing. */
export function themeFace(h: Handle, name: string, hasRole = false): unknown {
  if (name === "letterSpacing") return undefined;                   // (no theme sets it: nothing to look up)
  if (name === "textColor") return faceOf(themeAbove(h), name, "body");
  if (NOTED.h !== h) return faceHere(h, hasRole)?.[name as keyof Face];
  if (!NOTED.found) { NOTED.found = true; NOTED.face = faceHere(h, hasRole); }
  return NOTED.face?.[name as keyof Face];
}
const faceHere = (h: Handle, hasRole: boolean): Face | undefined => sharedFace(themeAbove(h), hasRole ? value(h, "textRole") : "body", systemText(h));
/** The run whose whole face is being worked out, by one rule: its theme's face, found (and
 *  subscribed to) once. */
const NOTED: { h: Handle; found: boolean; face: Face | undefined } = { h: -1, found: false, face: undefined };
export function oneTheme<T>(h: Handle, work: (h: Handle) => T): T {
  if (NOTED.h !== -1) return work(h);
  NOTED.h = h; NOTED.found = false;
  try { return work(h); } finally { NOTED.h = -1; NOTED.face = undefined; }
}

/** What a theme gives the text of one role: worked out once per theme and role, by a rule on the
 *  theme (provide.ts sharedAt), and the same object while its parts are the same. */
interface Face { readonly fontFamily: unknown; readonly fontSize: unknown; readonly fontWeight: unknown }
function sharedFace(theme: unknown, role: unknown, system: boolean): Face | undefined {
  if (theme == null || typeof theme !== "object") return undefined;
  const h = handleOf(theme);
  if (h < 0) return faceIn(theme, role, system);
  let last: Face | undefined;
  return sharedAt(h, (system ? "$system" : "$") + (FACE_NAME[role as string] ?? "bodyFace"), () => {
    const f = faceIn(theme, role, system);
    return last !== undefined && last.fontFamily === f.fontFamily && last.fontSize === f.fontSize && last.fontWeight === f.fontWeight ? last : (last = f);
  }) as Face;
}
const FACE_NAME: Readonly<Record<string, string>> = { title: "titleFace", heading: "headingFace", label: "labelFace", caption: "captionFace" };
const faceIn = (theme: unknown, role: unknown, system: boolean): Face =>
  ({ fontFamily: faceOf(theme, "fontFamily", role, system), fontSize: faceOf(theme, "fontSize", role), fontWeight: faceOf(theme, "fontWeight", role) });

/** The same, from a theme already in hand (a region's own: `providedTextStyle` at the view that
 *  provides the theme reads that theme, not the one above it). */
export function faceOf(theme: unknown, name: string, role: unknown, system = false): unknown {
  const t = theme as Record<string, unknown> | undefined | null;
  if (t == null || typeof t !== "object") return undefined;
  const part = ROLE_PART[typeof role === "string" ? role : "body"] ?? "Body";
  switch (name) {
    case "fontSize": return t[`type${part}Size`];
    case "fontWeight": return t[`type${part}Weight`];
    // the face: the system's for text the system draws (a control's: `systemText`) and for titles and
    // headings, a caption's own (a bitmap face exists at one size), else the theme's
    case "fontFamily": return (system ? t.typeSystemFamily : part == "Caption" ? t.typeCaptionFamily : part == "Title" || part == "Heading" ? t.typeSystemFamily : t.typeFamily) ?? t.typeFamily;
    case "textColor": return t.colorText;
    default: return undefined;
  }
}
