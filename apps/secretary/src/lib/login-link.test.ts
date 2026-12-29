import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { clearLoginTokenHref, readLoginToken, type LoginLocationLike } from "./login-link.js";

function loc(href: string): LoginLocationLike {
  const url = new URL(href);
  return { search: url.search, hash: url.hash };
}

describe("login token in URL fragment (AUTH-06)", () => {
  it("reads the login token from the hash and strips it from the URL", () => {
    assert.equal(readLoginToken("reentry", loc("https://x.test/app/#reentry=T1")).value, "T1");
    assert.equal(readLoginToken("reentry", loc("https://x.test/app/#reentry=T1")).source, "hash");
    assert.equal(clearLoginTokenHref("reentry", "https://x.test/app/?notificationId=7#reentry=T1"), "https://x.test/app/?notificationId=7");
    assert.equal(clearLoginTokenHref("reentry", "https://x.test/app/#reentry=T1&room=r1"), "https://x.test/app/#room=r1");
    assert.equal(clearLoginTokenHref("invite", "https://x.test/app/?invite=C1"), "https://x.test/app/");
  });

  it("still reads and strips the legacy query parameter", () => {
    assert.equal(readLoginToken("reentry", loc("https://x.test/app/?reentry=T2")).value, "T2");
    assert.equal(readLoginToken("reentry", loc("https://x.test/app/?reentry=T2")).source, "query");
    assert.equal(readLoginToken("invite", loc("https://x.test/app/?invite=CODE")).value, "CODE");
    assert.equal(clearLoginTokenHref("invite", "https://x.test/app/?invite=CODE&x=1"), "https://x.test/app/?x=1");
  });
});
