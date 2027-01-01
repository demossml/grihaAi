/** W9.4: видимость нижнего мобильного бара 2027. */
export interface MobileNavInput {
  flag: boolean;
  design: boolean;
  width: number;
  /** Высота окна: телефон в альбомной ориентации тоже мобильный, хотя ширина > 760. */
  height?: number;
  keyboardOpen: boolean;
  lightboxOpen: boolean;
}

export const MOBILE_BREAKPOINT_PX = 760;
export const KEYBOARD_THRESHOLD_PX = 120;

/** Телефон в альбомной ориентации: широкий, но низкий — рендерим мобильный каркас, а не десктопный. */
export const LANDSCAPE_MAX_HEIGHT_PX = 500;
export const LANDSCAPE_MAX_WIDTH_PX = 1000;

export function isMobileViewport(width: number, height: number = Number.POSITIVE_INFINITY): boolean {
  if (width < MOBILE_BREAKPOINT_PX) return true;
  return height <= LANDSCAPE_MAX_HEIGHT_PX && width <= LANDSCAPE_MAX_WIDTH_PX;
}

export function mobileNavVisibility(input: MobileNavInput): boolean {
  if (!input.flag || !input.design) return false;
  if (!isMobileViewport(input.width, input.height)) return false;
  if (input.keyboardOpen || input.lightboxOpen) return false;
  return true;
}

/** Клавиатура открыта, если visualViewport заметно ниже окна. */
export function isKeyboardOpen(innerHeight: number, visualViewportHeight: number | undefined): boolean {
  if (typeof visualViewportHeight !== "number") return false;
  return innerHeight - visualViewportHeight > KEYBOARD_THRESHOLD_PX;
}
