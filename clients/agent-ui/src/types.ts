/**
 * The A2UI 1.0 shapes Agent UI draws (design `~/zwiim-plans/2026-12-06-agent-ui-a2ui-design.md`).
 * The Host has checked every surface against Zwiim's catalog before it gets here.
 */

export const CATALOG_ID = "https://zwiim.dev/a2ui/catalogs/agent-ui/v1";

/** One component: its id, its catalog name, and its own properties. */
export interface A2uiComponent {
  id: string;
  component: string;
  [prop: string]: unknown;
}

export type A2uiMessage =
  | {
      version: "1.0";
      createSurface: { surfaceId: string; catalogId: string; components?: A2uiComponent[]; dataModel?: unknown };
    }
  | { version: "1.0"; updateComponents: { surfaceId: string; components: A2uiComponent[] } }
  | { version: "1.0"; updateDataModel: { surfaceId: string; path?: string; value?: unknown } }
  | { version: "1.0"; deleteSurface: { surfaceId: string } };

/** A surface as drawn: its components by id, its data, and the Host's version of it. */
export interface SurfaceState {
  surfaceId: string;
  components: ReadonlyMap<string, A2uiComponent>;
  data: unknown;
  version: number;
  /** The locale numbers, money and dates are written in. */
  locale: string;
  deleted?: boolean;
}

/** Where a template's child reads from: its item's pointer and its index. */
export interface Scope {
  path: string;
  index: number;
}
