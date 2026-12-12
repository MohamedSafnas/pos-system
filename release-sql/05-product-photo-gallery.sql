-- STAGING only, after scripts 01 and 02. Stop writers and back up first.
BEGIN;
SET LOCAL lock_timeout = '10s';
ALTER TABLE public.product_images ADD COLUMN slot integer NOT NULL DEFAULT 1 CHECK (slot BETWEEN 1 AND 5), ADD COLUMN storage_path text;
ALTER TABLE public.product_images ALTER COLUMN image_bytes DROP NOT NULL;
ALTER TABLE public.product_images DROP CONSTRAINT product_images_pkey;
ALTER TABLE public.product_images ADD PRIMARY KEY(product_id,color,slot);
ALTER TABLE public.product_images ADD CONSTRAINT product_images_location_check CHECK ((image_bytes IS NOT NULL AND storage_path IS NULL) OR (image_bytes IS NULL AND storage_path IS NOT NULL));
CREATE UNIQUE INDEX product_images_storage_path_idx ON public.product_images(storage_path) WHERE storage_path IS NOT NULL;
COMMIT;
