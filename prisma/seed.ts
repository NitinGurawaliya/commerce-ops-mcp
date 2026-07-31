/**
 * Seed skeleton — Phase 1.
 *
 * Phase 2 will populate the synthetic scenarios:
 *   A) Payment captured, order still pending  → sync_order_to_paid
 *   B) Order fulfilled, missing tracking      → attach_tracking
 *   C) Payment failed, order still processing → hold_and_escalate
 *   D) Healthy control case                   → no action
 *   E) Anomaly explained by an open incident
 *   F) Flaky resolution order (partial failure via seeded data, not a tool flag)
 *
 * No domain seed data yet — this only verifies Prisma connectivity.
 */
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

async function main() {
  // Clear in FK-safe order so re-seeding is idempotent once scenarios land.
  await prisma.resolutionToken.deleteMany();
  await prisma.orderEvent.deleteMany();
  await prisma.payment.deleteMany();
  await prisma.fulfillment.deleteMany();
  await prisma.order.deleteMany();
  await prisma.incident.deleteMany();
  await prisma.customer.deleteMany();

  // Placeholder row so `db:seed` proves the schema works end-to-end.
  // Replace with full scenario suite in Phase 2.
  await prisma.customer.create({
    data: {
      id: "cust_seed_placeholder",
      email: "seed.placeholder@example.com",
      name: "Seed Placeholder",
      tier: "standard",
      notes: "Phase 1 placeholder — remove when real scenarios are seeded.",
    },
  });

  console.log("Seed skeleton complete (placeholder customer only).");
}

main()
  .catch((error) => {
    console.error("Seed failed:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
