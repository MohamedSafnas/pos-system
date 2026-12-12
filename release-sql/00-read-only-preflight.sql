-- Read-only. Run on staging and compare with production before scheduling downtime.
SELECT 'products' AS table_name, count(*) AS row_count, coalesce(sum(stock),0) AS total_stock FROM public.products
UNION ALL SELECT 'product_variants',count(*),coalesce(sum(stock),0) FROM public.product_variants;
SELECT count(*) AS products_with_overallocated_stock FROM public.products p WHERE coalesce(p.stock,0)<(SELECT coalesce(sum(v.stock),0) FROM public.product_variants v WHERE v.product_id=p.id);
SELECT count(*) AS variants_with_invalid_stock_or_parent FROM public.product_variants v WHERE v.product_id IS NULL OR v.stock IS NULL OR v.stock<0;
SELECT conname,pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid='public.product_variants'::regclass;
SELECT count(*) AS repeated_nonempty_skus FROM (SELECT sku FROM public.product_variants WHERE nullif(trim(sku),'') IS NOT NULL GROUP BY sku HAVING count(*)>1) s;
SELECT required.column_name AS missing_return_column FROM (VALUES ('size'),('cost'),('item_discount'),('return_amount'),('due_adjusted_amount'),('cash_refund_amount'),('store_credit_amount'),('exchange_balance_amount'),('return_type'),('reason'),('item_condition'),('restocked'),('admin_override'),('override_reason')) required(column_name) WHERE NOT EXISTS (SELECT 1 FROM information_schema.columns c WHERE c.table_schema='public' AND c.table_name='returns' AND c.column_name=required.column_name);
SELECT to_regclass('public.users') IS NOT NULL AS users_table_visible;
