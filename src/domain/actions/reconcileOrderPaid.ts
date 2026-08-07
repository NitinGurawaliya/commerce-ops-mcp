import type { PrismaClient } from "@prisma/client";
import type { ApplyOutcome, OrderBundle } from "../types.js";

const ACTION = "reconcile_order_paid" as const;

function loadBundle(
  prisma: PrismaClient,
  orderId: string,
): Promise<OrderBundle | null> {
  return prisma.order.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      status: true,
      flakyApply: true,
      payment: { select: { status: true, amountCents: true } },
      fulfillment: { select: { status: true } },
    },
  });
}

async function findPriorOutcome(
  prisma: PrismaClient,
  token: string,
): Promise<ApplyOutcome | null> {
  const prior = await prisma.orderEvent.findFirst({
    where: {
      token,
      type: ACTION,
      outcomeJson: { not: null },
    },
    orderBy: { createdAt: "desc" },
  });
  if (!prior?.outcomeJson) return null;
  return JSON.parse(prior.outcomeJson) as ApplyOutcome;
}

/**
 * reconcile_order_paid
 *
 * Preconditions: payment.status === captured AND order.status === pending.
 * Mutates: order status → paid + audit event (single atomic transaction).
 * Never writes Payment or Fulfillment rows.
 */
export async function reconcileOrderPaid(
  prisma: PrismaClient,
  args: { orderId: string; token: string },
): Promise<ApplyOutcome> {
  const { orderId, token } = args;

  // Idempotent retry: return previously recorded outcome, no second mutation.
  const prior = await findPriorOutcome(prisma, token);
  if (prior) {
    return {
      ...prior,
      kind: "idempotent_replay",
      message: `Idempotent replay: ${ACTION} already applied for this token.`,
      steps: [
        ...prior.steps,
        { step: "idempotent_replay", ok: true },
      ],
    };
  }

  const bundle = await loadBundle(prisma, orderId);
  if (!bundle) {
    return {
      action: ACTION,
      orderId,
      kind: "rejected",
      previousStatus: null,
      newStatus: null,
      steps: [{ step: "load_order", ok: false, error: "order_not_found" }],
      auditEventId: null,
      message: `Order ${orderId} not found.`,
    };
  }

  if (!bundle.payment || bundle.payment.status !== "captured") {
    return {
      action: ACTION,
      orderId,
      kind: "rejected",
      previousStatus: bundle.status,
      newStatus: null,
      steps: [
        {
          step: "precondition_payment_captured",
          ok: false,
          error: "payment_not_captured",
        },
      ],
      auditEventId: null,
      message: "Requires payment.status === captured.",
    };
  }

  if (bundle.status !== "pending") {
    return {
      action: ACTION,
      orderId,
      kind: "rejected",
      previousStatus: bundle.status,
      newStatus: null,
      steps: [
        {
          step: "precondition_order_pending",
          ok: false,
          error: `order_status_is_${bundle.status}`,
        },
      ],
      auditEventId: null,
      message: "Requires order.status === pending.",
    };
  }

  const previousStatus = bundle.status;

  try {
    const outcome = await prisma.$transaction(async (tx) => {
      const updated = await tx.order.update({
        where: { id: orderId },
        data: { status: "paid" },
      });

      if (bundle.flakyApply) {
        // Simulates audit-write failure; transaction rolls back the order update.
        throw new Error("simulated_audit_write_failure");
      }

      const draft: ApplyOutcome = {
        action: ACTION,
        orderId,
        kind: "applied",
        previousStatus,
        newStatus: updated.status,
        steps: [
          { step: "update_order_status", ok: true },
          { step: "write_audit_event", ok: true },
        ],
        auditEventId: null,
        message: `Reconciled order ${orderId}: ${previousStatus} → paid.`,
      };

      const event = await tx.orderEvent.create({
        data: {
          orderId,
          source: "ops",
          type: ACTION,
          token,
          message: draft.message,
          outcomeJson: JSON.stringify({ ...draft, auditEventId: "pending" }),
        },
      });

      const finalOutcome: ApplyOutcome = {
        ...draft,
        auditEventId: event.id,
      };

      await tx.orderEvent.update({
        where: { id: event.id },
        data: { outcomeJson: JSON.stringify(finalOutcome) },
      });

      await tx.resolutionToken.updateMany({
        where: { token },
        data: { usedAt: new Date() },
      });

      return finalOutcome;
    });

    return outcome;
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : String(error);
    return {
      action: ACTION,
      orderId,
      kind: "rejected",
      previousStatus,
      newStatus: null,
      steps: [
        { step: "update_order_status", ok: false, error: errMsg },
        { step: "write_audit_event", ok: false, error: errMsg },
        { step: "transaction_rolled_back", ok: true },
      ],
      auditEventId: null,
      message: `Atomic apply failed; order left unchanged. ${errMsg}`,
    };
  }
}
