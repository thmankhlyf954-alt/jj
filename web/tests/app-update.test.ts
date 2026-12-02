import { test } from "node:test";
import assert from "node:assert/strict";
import { buildOfTag, currentBuild, newerBuild, LATEST_APK } from "../src/lib/app-update.ts";

test("reads the build number of this app and of release tags", () => {
  assert.equal(currentBuild("45"), 45);
  assert.equal(currentBuild(""), null);
  assert.equal(currentBuild(undefined), null);
  assert.equal(currentBuild("4.5"), null);
  assert.equal(buildOfTag("v1.0.46"), 46);
  assert.equal(buildOfTag("v2.0.1"), null);
  assert.equal(buildOfTag(null), null);
});

test("offers an update only for a newer build", () => {
  assert.deepEqual(newerBuild(45, "v1.0.46"), { latest: 46, url: LATEST_APK });
  assert.equal(newerBuild(46, "v1.0.46"), null);
  assert.equal(newerBuild(47, "v1.0.46"), null);
  assert.equal(newerBuild(null, "v1.0.46"), null, "web and debug builds never ask");
  assert.equal(newerBuild(45, "nonsense"), null);
});
