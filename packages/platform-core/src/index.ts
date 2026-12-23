/**
 * @platform/core: the contract every module implements, and the registry the
 * shell reads to build navigation. Also the platform's ID format.
 *
 * STAND-IN: when the real platform exists, this package's contents move there.
 * Modules only depend on the types and functions exported here.
 */

export { newId, idTime, isId } from "./ids";
export { csvField, csvText, parseCsv, toCsv } from "./csv";

/** A link the shell shows in the platform navigation. */
export interface NavItem {
  label: string;
  /** Absolute path inside the platform, e.g. `/docket`. */
  href: string;
}

/** What a module declares about itself. */
export interface PlatformModule {
  /** Lowercase ID, also the route segment, package suffix and database table prefix. */
  id: string;
  /** Name shown to workspace members (never to respondents). */
  name: string;
  nav: NavItem[];
  /**
   * Usage metrics the module reports to billing (e.g. `responses`). Limits are
   * only ever reported to the owner: a module never refuses work because of one.
   */
  usageMetrics: string[];
}

const MODULE_ID = /^[a-z][a-z0-9]{1,30}$/;

/** Checks a module manifest and returns it unchanged. */
export function defineModule<T extends PlatformModule>(module: T): T {
  if (!MODULE_ID.test(module.id)) throw new Error(`Module ID "${module.id}" must be 2–31 lowercase letters or digits.`);
  for (const item of module.nav) {
    if (!item.href.startsWith(`/${module.id}`)) throw new Error(`Nav link ${item.href} must live under /${module.id}.`);
  }
  return module;
}

/** The modules installed in this platform, in nav order. */
export class ModuleRegistry {
  readonly #modules = new Map<string, PlatformModule>();

  register(module: PlatformModule): this {
    if (this.#modules.has(module.id)) throw new Error(`Module "${module.id}" is already registered.`);
    this.#modules.set(module.id, defineModule(module));
    return this;
  }

  get(id: string): PlatformModule | undefined {
    return this.#modules.get(id);
  }

  list(): PlatformModule[] {
    return [...this.#modules.values()];
  }

  nav(): NavItem[] {
    return this.list().flatMap((m) => m.nav);
  }
}
