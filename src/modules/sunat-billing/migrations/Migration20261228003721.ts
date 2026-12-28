import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261228003721 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`create table if not exists "receipt_request" ("id" text not null, "type" text check ("type" in ('boleta', 'factura')) null, "document_type" text check ("document_type" in ('dni', 'ce', 'ruc')) not null, "document_number" text not null, "customer_name" text not null, "fiscal_address" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "receipt_request_pkey" primary key ("id"), constraint receipt_request_ruc_iff_factura check ((document_type = 'ruc') = (type IS NOT DISTINCT FROM 'factura')), constraint receipt_request_fiscal_address_iff_factura check ((fiscal_address IS NOT NULL) = (type IS NOT DISTINCT FROM 'factura')), constraint receipt_request_dni_format check (document_type <> 'dni' OR document_number ~ '^[0-9]{8}\$'), constraint receipt_request_ce_format check (document_type <> 'ce' OR document_number ~ '^[A-Z0-9]{9,12}\$'), constraint receipt_request_ruc_format check (document_type <> 'ruc' OR document_number ~ '^(10|20)[0-9]{9}\$'), constraint receipt_request_customer_name_length check (btrim(customer_name) <> '' AND char_length(customer_name) <= 150), constraint receipt_request_fiscal_address_length check (btrim(fiscal_address) <> '' AND char_length(fiscal_address) <= 200));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_receipt_request_deleted_at" ON "receipt_request" ("deleted_at") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "receipt_request" cascade;`);
  }

}
