import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

export const OXC_FAIL =
  "flaregate: oxc-parser native bindings failed to load. Termux/Android proot is unsupported; use desktop Linux, macOS, or Windows (Node >=22.19).";

/** Lazy require so the CLI entry can load without natives; exits 1 with OXC_FAIL on miss. */
export function loadOxcParser(): {
  parseSync: (filename: string, code: string) => {
    program: unknown;
    errors: { severity?: string }[];
    module: {
      hasModuleSyntax: boolean;
      staticImports: { moduleRequest: { value: string } }[];
      staticExports: { entries: { moduleRequest?: { value: string } | null }[] }[];
      dynamicImports: { moduleRequest: { start: number; end: number } }[];
    };
  };
} {
  try {
    return require("oxc-parser") as ReturnType<typeof loadOxcParser>;
  } catch {
    console.error(OXC_FAIL);
    process.exit(1);
  }
}

export function loadOxcResolver(): {
  ResolverFactory: new (opts: Record<string, unknown>) => {
    sync: (dir: string, spec: string) => { path?: string; error?: string };
  };
} {
  try {
    return require("oxc-resolver") as ReturnType<typeof loadOxcResolver>;
  } catch {
    console.error(OXC_FAIL);
    process.exit(1);
  }
}
