-- STAGING FIRST. Back up the database and pause ALL POS writers before running.
-- Requires the supplied existing product_variants_product_id_size_key constraint.
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE public.product_variants, public.bill_items, public.returns IN ACCESS EXCLUSIVE MODE;
ALTER TABLE public.product_variants
 ADD COLUMN color text NOT NULL DEFAULT '',
 ADD COLUMN color_hex text,
 ADD COLUMN attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
 ADD CONSTRAINT product_variants_color_hex_check CHECK (color_hex IS NULL OR color_hex ~ '^#[0-9A-Fa-f]{6}$'),
 ADD CONSTRAINT product_variants_attributes_check CHECK (jsonb_typeof(attributes)='object');
ALTER TABLE public.bill_items ADD COLUMN color text, ADD COLUMN variant_attributes jsonb;
ALTER TABLE public.returns ADD COLUMN color text, ADD COLUMN variant_attributes jsonb;
ALTER TABLE public.product_variants DROP CONSTRAINT product_variants_product_id_size_key;
-- Color is case-insensitive; JSONB compares object values, independent of key order.
CREATE UNIQUE INDEX product_variants_option_identity_idx ON public.product_variants (product_id,size,lower(color),attributes);
-- Images are stored separately, so inventory lists and offline cache remain small.
CREATE TABLE public.product_images (
 product_id bigint NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
 color text NOT NULL DEFAULT '',
 mime_type text NOT NULL CHECK (mime_type IN ('image/jpeg','image/png','image/webp')),
 image_bytes bytea NOT NULL CHECK (octet_length(image_bytes) BETWEEN 1 AND 262144),
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(product_id,color),
 CHECK (color=lower(btrim(color)))
);
ALTER TABLE public.product_images ENABLE ROW LEVEL SECURITY;
COMMIT;
