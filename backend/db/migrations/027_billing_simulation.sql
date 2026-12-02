-- Solo referencias del proveedor y metadatos. No existen columnas PAN/CVC.
BEGIN;
CREATE TABLE IF NOT EXISTS public.billing_accounts (
 owner_hash TEXT PRIMARY KEY CHECK(owner_hash ~ '^[a-f0-9]{64}$'),
 stripe_customer_id TEXT NOT NULL UNIQUE CHECK(stripe_customer_id ~ '^cus_[A-Za-z0-9]+$'),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.billing_payment_methods (
 id UUID PRIMARY KEY,
 owner_hash TEXT NOT NULL CHECK(owner_hash ~ '^[a-f0-9]{64}$'),
 provider TEXT NOT NULL CHECK(provider IN ('demo','stripe_test')),
 provider_ref TEXT NOT NULL CHECK(
  (provider='demo' AND provider_ref IN ('demo_visa','demo_mastercard','demo_declined','demo_authentication'))
  OR (provider='stripe_test' AND provider_ref ~ '^pm_[A-Za-z0-9]+$')),
 brand TEXT NOT NULL CHECK(brand IN ('visa','mastercard','amex','discover','diners','jcb','unionpay','unknown')),
 last4 TEXT NOT NULL CHECK(last4 ~ '^[0-9]{4}$'),
 exp_month INTEGER NOT NULL CHECK(exp_month BETWEEN 1 AND 12),
 exp_year INTEGER NOT NULL CHECK(exp_year BETWEEN 2026 AND 2200),
 scenario TEXT NOT NULL CHECK(scenario IN ('approved','declined','requires_action')),
 consent_version TEXT NOT NULL CHECK(consent_version='save-method-test-v1'),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(owner_hash,provider,provider_ref)
);
CREATE INDEX IF NOT EXISTS billing_payment_methods_owner ON public.billing_payment_methods(owner_hash,created_at DESC);
CREATE TABLE IF NOT EXISTS public.billing_simulations (
 id UUID PRIMARY KEY,
 owner_hash TEXT NOT NULL CHECK(owner_hash ~ '^[a-f0-9]{64}$'),
 plan_id TEXT NOT NULL CHECK(plan_id IN ('standard','plus')),
 amount INTEGER NOT NULL CHECK((plan_id='standard' AND amount=40000) OR (plan_id='plus' AND amount=130000)),
 currency TEXT NOT NULL CHECK(currency='MXN'),
 status TEXT NOT NULL CHECK(status IN ('succeeded','declined','requires_action')),
 payment_method_id UUID NOT NULL,
 brand TEXT NOT NULL CHECK(brand IN ('visa','mastercard','amex','discover','diners','jcb','unionpay','unknown')),
 last4 TEXT NOT NULL CHECK(last4 ~ '^[0-9]{4}$'),
 idempotency_key UUID NOT NULL,
 request_digest TEXT NOT NULL CHECK(request_digest ~ '^[a-f0-9]{64}$'),
 simulated BOOLEAN NOT NULL CHECK(simulated IS TRUE),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(owner_hash,idempotency_key)
);
CREATE INDEX IF NOT EXISTS billing_simulations_owner ON public.billing_simulations(owner_hash,created_at DESC);
ALTER TABLE public.billing_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_payment_methods ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_simulations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.billing_accounts,public.billing_payment_methods,public.billing_simulations FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,DELETE ON public.billing_payment_methods,public.billing_simulations TO service_role;
GRANT SELECT,INSERT ON public.billing_accounts TO service_role;
DROP POLICY IF EXISTS billing_accounts_server ON public.billing_accounts;
CREATE POLICY billing_accounts_server ON public.billing_accounts TO service_role USING(true) WITH CHECK(true);
DROP POLICY IF EXISTS billing_methods_server ON public.billing_payment_methods;
CREATE POLICY billing_methods_server ON public.billing_payment_methods TO service_role USING(true) WITH CHECK(true);
DROP POLICY IF EXISTS billing_simulations_server ON public.billing_simulations;
CREATE POLICY billing_simulations_server ON public.billing_simulations TO service_role USING(true) WITH CHECK(true);
NOTIFY pgrst,'reload schema';
COMMIT;
