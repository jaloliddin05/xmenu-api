-- One live iiko integration per iiko organization (audit B-20).
--
-- Two venues connected to the same iiko organization would overwrite each other's webhook in iiko: enabling the
-- second replaces the first one's webhook secret, and the first stops receiving order and stop-list events.
-- "Live" = every status but `disconnected` (a disconnected integration keeps its external_org_id as history and
-- must not block the organization). A draft counts: the organization is chosen in step 2, before enabling.
--
-- Prisma's schema language cannot express a filtered unique index, so it is created by hand here (as for
-- customer_organization_id_phone_active_key). PosIntegrationService.setOrganization checks first and also
-- turns the unique violation (P2002) of a concurrent request into the same field error.
--
-- Existing data: a duplicate stops the migration with a readable message instead of picking a winner.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "public"."pos_integration"
    WHERE "external_org_id" IS NOT NULL AND "status" <> 'disconnected'
    GROUP BY "external_org_id"
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'pos_integration: several live integrations share one external_org_id; disconnect or fix them first';
  END IF;
END
$$;

CREATE UNIQUE INDEX "pos_integration_external_org_id_live_key"
  ON "public"."pos_integration" ("external_org_id")
  WHERE "external_org_id" IS NOT NULL AND "status" <> 'disconnected';
