export function isStandaloneDisplay(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia("(display-mode: standalone)").matches || Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
}

export function installHintForPlatform(): string {
  const ua = typeof navigator !== "undefined" ? navigator.userAgent.toLowerCase() : "";
  if (/iphone|ipad|ipod/.test(ua)) return "Откройте «Поделиться» → «На экран Домой»";
  if (/android/.test(ua)) return "Откройте меню браузера → «Установить приложение»";
  return "Откройте меню браузера → «Установить Гришу»";
}
