import { ConnectorStore } from "./ConnectorStore.js";
import { OAuthService } from "./OAuthService.js";
import { TokenVault } from "./TokenVault.js";

let store: ConnectorStore | null = null;
let oauth: OAuthService | null = null;
let vault: TokenVault | null = null;

export function getConnectorStore(): ConnectorStore {
  if (!store) store = new ConnectorStore();
  return store;
}

export function getTokenVault(): TokenVault {
  if (!vault) vault = new TokenVault();
  return vault;
}

export function getOAuthService(): OAuthService {
  if (!oauth) {
    oauth = new OAuthService(getConnectorStore(), getTokenVault());
  }
  return oauth;
}

export { ConnectorStore } from "./ConnectorStore.js";
export { OAuthService, DEFAULT_OAUTH_PROVIDERS, pkceChallenge } from "./OAuthService.js";
export { TokenVault } from "./TokenVault.js";
