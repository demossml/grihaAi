import { createEvolutionSinkFromEnv } from "@griha/core";

export const telegramEvolutionSink = createEvolutionSinkFromEnv({
  ...process.env,
  EVOLUTION_SERVICE: "agent",
});
