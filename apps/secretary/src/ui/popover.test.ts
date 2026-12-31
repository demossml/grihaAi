import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { anchorAttributes, anchorNameFor, anchorPositioningSupported, createPopoverController, popoverAttributes, popoverSupported } from "./popover.js";

describe("popover helpers", () => {
  it("normalises anchor names", () => {
    assert.equal(anchorNameFor("chat-menu"), "--chat-menu");
    assert.equal(anchorNameFor("a b!c"), "--a-b-c");
  });

  it("renders popover attributes", () => {
    const attrs = popoverAttributes({ id: "chat-menu", anchorId: "chat-menu-btn", placement: "bottom-end", role: "menu" });
    assert.match(attrs, /popover="auto"/);
    assert.match(attrs, /role="menu"/);
    assert.match(attrs, /data-placement="bottom-end"/);
    assert.match(attrs, /position-anchor:--chat-menu-btn/);
    const manual = popoverAttributes({ id: "x", anchorId: "y", placement: "top-start", lightDismiss: false });
    assert.match(manual, /popover="manual"/);
  });

  it("renders anchor button attributes", () => {
    const attrs = anchorAttributes({ anchorId: "chat-menu-btn", id: "chat-menu", role: "menu" });
    assert.match(attrs, /aria-haspopup="menu"/);
    assert.match(attrs, /aria-expanded="false"/);
    assert.match(attrs, /anchor-name:--chat-menu-btn/);
    assert.match(anchorAttributes({ anchorId: "b", id: "p", role: "dialog" }), /aria-haspopup="dialog"/);
  });

  it("degrades gracefully in Node", () => {
    assert.equal(popoverSupported(), false);
    assert.equal(anchorPositioningSupported(), false);
    const controller = createPopoverController();
    controller.show({ id: "x", anchorId: "y", placement: "bottom-start" });
    assert.equal(controller.isOpen("x"), false);
    controller.hideAll();
  });
});
