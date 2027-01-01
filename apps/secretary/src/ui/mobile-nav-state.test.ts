import { test } from "node:test";
import assert from "node:assert/strict";
import { appHeightPx, isKeyboardOpen, mobileNavVisibility } from "./mobile-nav-state.js";

const base = { flag: true, design: true, width: 390, keyboardOpen: false, lightboxOpen: false };

test("mobileNavVisibility: таблица условий", () => {
  assert.equal(mobileNavVisibility(base), true);
  assert.equal(mobileNavVisibility({ ...base, flag: false }), false);
  assert.equal(mobileNavVisibility({ ...base, design: false }), false);
  assert.equal(mobileNavVisibility({ ...base, width: 768 }), false);
  assert.equal(mobileNavVisibility({ ...base, width: 1024 }), false);
  assert.equal(mobileNavVisibility({ ...base, keyboardOpen: true }), false);
  assert.equal(mobileNavVisibility({ ...base, lightboxOpen: true }), false);
  assert.equal(mobileNavVisibility({ ...base, width: 759 }), true);
  assert.equal(mobileNavVisibility({ ...base, width: 760 }), false);
});

test("isKeyboardOpen: порог 120px", () => {
  assert.equal(isKeyboardOpen(800, undefined), false);
  assert.equal(isKeyboardOpen(800, 700), false);
  assert.equal(isKeyboardOpen(800, 679), true);
  assert.equal(isKeyboardOpen(800, 680), false);
  assert.equal(isKeyboardOpen(800, 800), false);
});

test("appHeightPx: без клавиатуры — layout-viewport (бар у нижнего края), с клавиатурой — visualViewport", () => {
  // iOS standalone: visualViewport может быть меньше на safe-area — берём innerHeight, чтобы бар был внизу.
  assert.equal(appHeightPx(844, 810), 844);
  assert.equal(appHeightPx(844, 844), 844);
  // Клавиатура открыта (разница больше порога) — каркас сжимается до visualViewport.
  assert.equal(appHeightPx(844, 500), 500);
  // Без visualViewport — innerHeight.
  assert.equal(appHeightPx(844, undefined), 844);
});
