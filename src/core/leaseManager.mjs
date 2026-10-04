import { randomUUID } from "node:crypto";

import { appendLog } from "./logger.mjs";

const leasesByResource = new Map();

function record(kind, lease) {
  void appendLog(kind, {
    resource: lease.resource,
    leaseId: lease.leaseId,
    ownerHash: lease.ownerHash,
    expiresAtMs: lease.expiresAtMs
  }).catch(() => {});
}

function nowMs() {
  return Date.now();
}

function requireOwner(owner) {
  if (!owner?.id || !owner?.hash) {
    throw new Error("Lease exige um owner resolvido.");
  }
  return owner;
}

function requireResource(resource) {
  const value = String(resource || "").trim();
  if (!value) throw new Error("Lease exige um recurso nomeado.");
  return value;
}

function expire(resource, timestamp = nowMs()) {
  const lease = leasesByResource.get(resource);
  if (lease && lease.expiresAtMs <= timestamp) {
    leasesByResource.delete(resource);
    record("lease_expire", lease);
    return true;
  }
  return false;
}

export function acquireLease(owner, resource, ttlMs) {
  const resolvedOwner = requireOwner(owner);
  const name = requireResource(resource);
  const ttl = Math.max(1000, Number(ttlMs || 0));
  const timestamp = nowMs();
  expire(name, timestamp);
  const existing = leasesByResource.get(name);

  if (existing && existing.ownerId !== resolvedOwner.id) {
    throw new Error(`Recurso ocupado: ${name}`);
  }

  const lease = existing || {
    leaseId: randomUUID(),
    ownerId: resolvedOwner.id,
    ownerHash: resolvedOwner.hash,
    resource: name,
    acquiredAtMs: timestamp
  };
  lease.expiresAtMs = timestamp + ttl;
  leasesByResource.set(name, lease);
  record(existing ? "lease_renew" : "lease_acquire", lease);
  return Object.freeze({ ...lease });
}

export function renewLease(owner, leaseId, ttlMs) {
  const resolvedOwner = requireOwner(owner);
  const ttl = Math.max(1000, Number(ttlMs || 0));
  const timestamp = nowMs();
  const lease = [...leasesByResource.values()].find(item => item.leaseId === String(leaseId));

  if (!lease || lease.ownerId !== resolvedOwner.id || lease.expiresAtMs <= timestamp) {
    if (lease?.expiresAtMs <= timestamp) leasesByResource.delete(lease.resource);
    throw new Error("Lease não encontrado.");
  }

  lease.expiresAtMs = timestamp + ttl;
  record("lease_renew", lease);
  return Object.freeze({ ...lease });
}

export function assertLeaseOwned(owner, resource) {
  const resolvedOwner = requireOwner(owner);
  const name = requireResource(resource);
  expire(name);
  const lease = leasesByResource.get(name);

  if (!lease || lease.ownerId !== resolvedOwner.id) {
    throw new Error(`Lease não pertence ao owner para: ${name}`);
  }

  return Object.freeze({ ...lease });
}

export function releaseLease(owner, leaseId) {
  const resolvedOwner = requireOwner(owner);
  const lease = [...leasesByResource.values()].find(item => item.leaseId === String(leaseId));

  if (!lease || lease.ownerId !== resolvedOwner.id) {
    throw new Error("Lease não encontrado.");
  }

  leasesByResource.delete(lease.resource);
  record("lease_release", lease);
  return { released: true, resource: lease.resource };
}

export function listLeasesForOwner(owner) {
  const resolvedOwner = requireOwner(owner);
  for (const resource of leasesByResource.keys()) expire(resource);
  return [...leasesByResource.values()]
    .filter(lease => lease.ownerId === resolvedOwner.id)
    .map(lease => Object.freeze({
      leaseId: lease.leaseId,
      resource: lease.resource,
      acquiredAtMs: lease.acquiredAtMs,
      expiresAtMs: lease.expiresAtMs
    }));
}
