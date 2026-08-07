import type { PrismaClient } from "@prisma/client";
import type { ApplyOutcome, OrderBundle } from "../types.js";

const ACTION = "place_order_on_hold" as const;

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

function paymentEligible(
  status: OrderBundle["payment"],
): status is NonNullable<OrderBundle["payment"]> {
  return !!status && (status.status === "failed" || status.status === "voided");
}

function orderEligible(status: OrderBundle["status"]): boolean {
  return status === "processing" || status === "paid";
}

/**
 * place_order_on_hold
 *
 * Exact preconditions for a full hold (order status → on_hold):
 *   payment.status ∈ {failed, voided}
 *   AND order.status ∈ {processing, paid}
 *   AND fulfillment.status === unfulfilled (or no fulfillment row)
 *
 * If payment/order preconditions hold but fulfillment has already started
 * (picking | shipped | delivered | failed), do NOT mutate order status —
 * write an escalation-only audit event instead.
 *
 * Order status + audit (when holding) are a single atomic $transaction.
 * Never writes Payment or Fulfillment rows.
 */
export async function placeOrderOnHold(
  prisma: PrismaClient,
  args: { orderId: string; token: string },
): Promise<ApplyOutcome> {
  const { orderId, token } = args;

  const prior = await findPriorOutcome(prisma, token);
  if (prior) {
    return {
      ...prior,
      kind: "idempotent_replay",
      message: `Idempotent replay: ${ACTION} already applied for this token.`,
      steps: [...prior.steps, { step: "idempotent_replay", ok: true }],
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

  if (!paymentEligible(bundle.payment)) {
    return {
      action: ACTION,
      orderId,
      kind: "rejected",
      previousStatus: bundle.status,
      newStatus: null,
      steps: [
        {
          step: "precondition_payment",
          ok: false,
          error: "payment_must_be_failed_or_voided",
        },
      ],
      auditEventId: null,
      message: "Requires payment.status === failed | voided.",
    };
  }

  if (!orderEligible(bundle.status)) {
    return {
      action: ACTION,
      orderId,
      kind: "rejected",
      previousStatus: bundle.status,
      newStatus: null,
      steps: [
        {
          step: "precondition_order",
          ok: false,
          error: `order_status_is_${bundle.status}`,
        },
      ],
      auditEventId: null,
      message: "Requires order.status === processing | paid.",
    };
  }

  const fulfillmentStatus = bundle.fulfillment?.status ?? "unfulfilled";
  const fulfillmentInMotion = fulfillmentStatus !== "unfulfilled";
  const previousStatus = bundle.status;

  // Fulfillment already started → escalation-only (audit event, no order mutate).
  if (fulfillmentInMotion) {
    try {
      const outcome = await prisma.$transaction(async (tx) => {
        if (bundle.flakyApply) {
          throw new Error("simulated_audit_write_failure");
        }

        const draft: ApplyOutcome = {
          action: ACTION,
          orderId,
          kind: "escalation_only",
          previousStatus,
          newStatus: previousStatus,
          fulfillmentBlocked: true,
          steps: [
            {
              step: "fulfillment_guard",
              ok: true,
              error: `fulfillment_status_is_${fulfillmentStatus}`,
            },
            { step: "skip_order_status_mutation", ok: true },
            { step: "write_escalation_audit", ok: true },
          ],
          auditEventId: null,
          message:
            `Fulfillment already ${fulfillmentStatus}; refused order hold to avoid ` +
            `indirect fulfillment impact. Escalation audit recorded only.`,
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
        fulfillmentBlocked: true,
        steps: [
          { step: "write_escalation_audit", ok: false, error: errMsg },
          { step: "transaction_rolled_back", ok: true },
        ],
        auditEventId: null,
        message: `Escalation audit failed; nothing committed. ${errMsg}`,
      };
    }
  }

  // Full hold: order → on_hold + audit, atomic.
  try {
    const outcome = await prisma.$transaction(async (tx) => {
      const updated = await tx.order.update({
        where: { id: orderId },
        data: { status: "on_hold" },
      });

      if (bundle.flakyApply) {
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
        message: `Placed order ${orderId} on hold: ${previousStatus} → on_hold.`,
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
