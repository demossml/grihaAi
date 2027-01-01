/** W9.4: видимость нижнего мобильного бара 2027. */
export interface MobileNavInput {
  flag: boolean;
  design: boolean;
  width: number;
  keyboardOpen: boolean;
  lightboxOpen: boolean;
}

export const MOBILE_BREAKPOINT_PX = 760;
export const KEYBOARD_THRESHOLD_PX = 120;

export function mobileNavVisibility(input: MobileNavInput): boolean {
  if (!input.flag || !input.design) return false;
  if (input.width >= MOBILE_BREAKPOINT_PX) return false;
  if (input.keyboardOpen || input.lightboxOpen) return false;
  return true;
}

/** Клавиатура открыта, если visualViewport заметно ниже окна. */
export function isKeyboardOpen(innerHeight: number, visualViewportHeight: number | undefined): boolean {
  if (typeof visualViewportHeight !== "number") return false;
  return innerHeight - visualViewportHeight > KEYBOARD_THRESHOLD_PX;
}
