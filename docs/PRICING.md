# Provider pricing and fallback tariff

Cost estimation uses `MODEL_PRICING` in `packages/providers/src/pricing.ts`.

- Known models (`deepseek-flash`, `deepseek-v4-pro`) use their published peak prices.
- A non-empty model that is not in `MODEL_PRICING` (custom/legacy/proxy model) is charged with the fallback tariff — the most expensive known price — so the `monthlyCostUsd` limit cannot be bypassed by choosing an unpriced model. An empty/absent model still costs 0.
- The fallback tariff can be overridden per installation (USD per 1M tokens):
  - `GRIHA_PROVIDER_FALLBACK_PRICE_INPUT_MISS` (default `0.99`)
  - `GRIHA_PROVIDER_FALLBACK_PRICE_INPUT_CACHE_HIT` (default `0.02`)
  - `GRIHA_PROVIDER_FALLBACK_PRICE_OUTPUT` (default `3.96`)

See also `deploy/griha-ai.env.example` (section “Provider pricing fallback”).
