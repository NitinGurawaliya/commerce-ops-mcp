import type {
  ApplyAction,
  FulfillmentStatus,
  OrderStatus,
  PaymentStatus,
} from "@prisma/client";

export type ApplyKind =
  | "applied"
  | "idempotent_replay"
  | "escalation_only"
  | "rejected";

export type ApplyStep = {
  step: string;
  ok: boolean;
  error?: string;
};

export type ApplyOutcome = {
  action: ApplyAction;
  orderId: string;
  kind: ApplyKind;
  previousStatus: OrderStatus | null;
  newStatus: OrderStatus | null;
  steps: ApplyStep[];
  auditEventId: string | null;
  message: string;
  /** True when fulfillment was in motion and hold was downgraded. */
  fulfillmentBlocked?: boolean;
};

export type OrderBundle = {
  id: string;
  status: OrderStatus;
  flakyApply: boolean;
  payment: { status: PaymentStatus; amountCents: number } | null;
  fulfillment: { status: FulfillmentStatus } | null;
};

export const APPLY_ACTIONS = [
  "reconcile_order_paid",
  "place_order_on_hold",
] as const satisfies readonly ApplyAction[];
