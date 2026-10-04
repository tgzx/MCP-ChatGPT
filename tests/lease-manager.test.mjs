import assert from "node:assert/strict";
import test from "node:test";

import {
  acquireLease,
  assertLeaseOwned,
  listLeasesForOwner,
  releaseLease,
  renewLease
} from "../src/core/leaseManager.mjs";

const ownerA = { id: "lease-owner-a", hash: "aaaaaaaaaaaaaaaa", source: "fixture" };
const ownerB = { id: "lease-owner-b", hash: "bbbbbbbbbbbbbbbb", source: "fixture" };

test("leases serialize physical resources without leaking another owner", () => {
  const resource = `desktop-gui:test-${Date.now()}`;
  const lease = acquireLease(ownerA, resource, 10_000);

  assert.equal(assertLeaseOwned(ownerA, resource).leaseId, lease.leaseId);
  assert.throws(() => acquireLease(ownerB, resource, 10_000), /Recurso ocupado/);
  assert.throws(() => assertLeaseOwned(ownerB, resource), /Lease não pertence/);
  assert.equal(renewLease(ownerA, lease.leaseId, 10_000).leaseId, lease.leaseId);
  assert.equal(listLeasesForOwner(ownerA).some(item => item.leaseId === lease.leaseId), true);
  assert.deepEqual(releaseLease(ownerA, lease.leaseId), { released: true, resource });
  assert.equal(listLeasesForOwner(ownerA).some(item => item.leaseId === lease.leaseId), false);
});
