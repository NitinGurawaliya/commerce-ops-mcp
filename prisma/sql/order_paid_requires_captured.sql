/**
 * Schema-level invariants not expressible in Prisma attributes.
 * Apply after migrate/push:
 *   psql "$DATABASE_URL" -f prisma/sql/order_paid_requires_captured.sql
 * (or wire into db:setup / Railway release).
 */

ALTER TABLE "Order"
  DROP CONSTRAINT IF EXISTS order_total_positive;
ALTER TABLE "Order"
  ADD CONSTRAINT order_total_positive CHECK ("totalCents" > 0);

ALTER TABLE "Payment"
  DROP CONSTRAINT IF EXISTS payment_amount_positive;
ALTER TABLE "Payment"
  ADD CONSTRAINT payment_amount_positive CHECK ("amountCents" > 0);

CREATE OR REPLACE FUNCTION enforce_order_paid_requires_captured_payment()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.status = 'paid' THEN
    IF NOT EXISTS (
      SELECT 1
      FROM "Payment" p
      WHERE p."orderId" = NEW.id
        AND p.status = 'captured'
    ) THEN
      RAISE EXCEPTION
        'CHECK_VIOLATION: order % cannot be paid without a captured payment',
        NEW.id;
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_order_paid_requires_captured ON "Order";

CREATE TRIGGER trg_order_paid_requires_captured
  BEFORE INSERT OR UPDATE OF status ON "Order"
  FOR EACH ROW
  EXECUTE FUNCTION enforce_order_paid_requires_captured_payment();
