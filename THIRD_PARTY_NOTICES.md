# Third-party notices

This repository contains small adaptations of source code from **T3 Code**
(https://github.com/pingdotgg/t3code), used under the MIT License:

- `packages/secretary-core/src/canonical-json.ts` - canonical JSON algorithm adapted from
  `packages/contracts/src/canonicalDigest.ts` (approval hashing changed to SHA-256).
- `packages/secretary-core/src/mode-limit.ts` - permission-mode ceiling/narrowing logic adapted from
  `apps/server/src/orchestration-v2/DispatchModeLimit.ts`.
- `packages/providers/src/model-catalog.ts` - model catalog reconciliation adapted from
  `packages/provider-core/src/server/ModelCatalog.ts`.
- `packages/providers/src/capabilities.ts` - capability descriptor concepts adapted from
  `packages/provider-core/src/server/ProviderAdapter.ts` and `@t3tools/contracts`.
- `apps/api/src/app/auth/permissions.ts` - route-permission table concepts adapted from
  `packages/contracts/src/clientRpcPermissions.ts` and `apps/server/src/auth/RpcAuthorization.ts`.
- `apps/api/src/app/turns/stream-budget.ts` and SSE framing - adapted from
  `apps/server/src/orchestration-v2/LiveStreamBudget.ts` and `apps/server/src/eventStreamResponse.ts`.

## T3 Code license

MIT License

Copyright (c) 2026 T3 Tools Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.


## tgcli

Telegram CLI behavior and GramJS integration in `packages/tgcli` are adapted from
**zeroexcore/tgcli** (https://github.com/zeroexcore/tgcli), used under the MIT License.

MIT License

Copyright (c) zeroexcore

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
