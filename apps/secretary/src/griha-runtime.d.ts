import type * as GrihaRuntimeModule from "@griha/client-runtime";

declare global {
  const GrihaRuntime: typeof GrihaRuntimeModule;
}

export {};
