import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildAlbumAgentMessage } from "../../../.pi/extensions/telegram-bot/TelegramBridge.js";
import type { AlbumBatch } from "../../../.pi/extensions/telegram-bot/media-group-buffer.js";

const batch: AlbumBatch = {
  chatId: "-100",
  groupId: "g1",
  caption: "зона: бар, смена Маша",
  items: [
    {
      updateId: 1,
      messageId: 10,
      fileId: "file-a",
      fileUniqueId: "ua",
      kind: "photo",
    },
    {
      updateId: 2,
      messageId: 11,
      fileId: "file-b",
      fileUniqueId: "ub",
      kind: "photo",
    },
  ],
};

describe("buildAlbumAgentMessage (P03)", () => {
  it("передаёт file_id каждого кадра — иначе describe альбома невозможен", () => {
    const text = buildAlbumAgentMessage(batch, null);
    assert.match(text, /\[файл 1\] file-a/);
    assert.match(text, /\[файл 2\] file-b/);
    assert.match(text, /telegram_media_group_id: g1/);
  });
});
