import pino from "pino";

export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  base: undefined,
  timestamp: pino.stdTimeFunctions.isoTime,
  redact: {
    paths: [
      "apiKey", "api_key", "token", "password", "secret", "authorization",
      "*.apiKey", "*.api_key", "*.token", "*.password", "*.secret", "*.authorization",
      "req.headers.authorization", "req.headers.cookie", "headers.authorization", "headers.cookie",
    ],
    censor: "<REDACTED>",
  },
});
