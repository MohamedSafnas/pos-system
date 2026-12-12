-- Apply after 05. Local testing first; pause writers before production.
BEGIN;
SET LOCAL lock_timeout='10s';
ALTER TABLE public.product_images DROP CONSTRAINT product_images_image_bytes_check;
ALTER TABLE public.product_images ADD CONSTRAINT product_images_image_bytes_check CHECK (octet_length(image_bytes) BETWEEN 1 AND 1048576);
COMMIT;
