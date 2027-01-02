const { test } = require("node:test");
const assert = require("node:assert/strict");
const v = require("../lib/nss-verify");

const NOW = Date.parse("2026-12-10T12:00:00Z");
const day = 86400000;

test("what needs checking", () => {
  assert.equal(v.view({}, NOW).reason, "No NSS number on the account");
  assert.equal(v.view({ nssNumber: "123" }, NOW).reason, "Never checked");
  const checked = (extra) => ({ nssNumber: "123", nssVerify: { state: "active", at: new Date(NOW - 10 * day).toISOString(), by: "wm", nssNumber: "123", ...extra } });
  assert.equal(v.view(checked(), NOW).needsCheck, false);
  assert.equal(v.view({ ...checked(), nssNumber: "456" }, NOW).reason, "NSS number changed since the last check");
  assert.equal(v.view(checked({ state: "lapsed" }), NOW).needsCheck, true);
  assert.equal(v.view(checked({ expires: "2026-12-01" }), NOW).reason, "NSS membership has expired since the last check");
  assert.equal(v.view(checked({ expires: "2027-06-01" }), NOW).needsCheck, false);
  assert.equal(v.view(checked({ at: new Date(NOW - 400 * day).toISOString() }), NOW).reason, "Last checked over a year ago");
});

test("recording a check", () => {
  const u = { nssNumber: "123" };
  assert.ok(v.parse({ state: "maybe" }, u, "wm").error);
  assert.ok(v.parse({ state: "active" }, {}, "wm").error);
  assert.ok(v.parse({ state: "active", expires: "next year" }, u, "wm").error);
  const r = v.parse({ state: "active", expires: "2027-03-31", note: "x\u0007y" }, u, "wm", NOW);
  assert.deepEqual(r.entry, { state: "active", at: new Date(NOW).toISOString(), by: "wm", nssNumber: "123", expires: "2027-03-31", note: "x y" });
  assert.equal(v.parse({ state: "clear" }, u, "wm").entry, null);
});

test("the directory link must be https", () => {
  assert.equal(v.cleanDirectoryUrl("http://caves.org/"), null);
  assert.equal(v.cleanDirectoryUrl("javascript:alert(1)"), null);
  assert.equal(v.cleanDirectoryUrl("https://user:pw@caves.org/"), null);
  assert.equal(v.cleanDirectoryUrl(" https://caves.org/members/directory "), "https://caves.org/members/directory");
});
