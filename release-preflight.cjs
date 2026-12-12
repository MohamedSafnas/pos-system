const tables=['products','product_variants','bills','bill_items','customers','customer_requests','due_payments','returns','audit_logs','users'];
async function preflight(c){
 const counts={};for(const t of tables){const r=await c.query(`SELECT count(*)::int AS n FROM public.${t}`);counts[t]=r.rows[0].n;}
 const variants=await c.query(`SELECT count(*)::int AS invalid FROM public.product_variants WHERE product_id IS NULL OR stock IS NULL OR stock<0`);
 const stock=await c.query(`SELECT count(*)::int AS invalid FROM public.products p WHERE stock IS NULL OR stock<0 OR stock<(SELECT coalesce(sum(v.stock),0) FROM public.product_variants v WHERE v.product_id=p.id)`);
 const duplicate=await c.query(`SELECT count(*)::int AS invalid FROM (SELECT sku FROM public.product_variants WHERE nullif(trim(sku),'') IS NOT NULL GROUP BY sku HAVING count(*)>1) q`);
 const constraint=await c.query(`SELECT count(*)::int AS n FROM pg_constraint WHERE conrelid='public.product_variants'::regclass AND conname='product_variants_product_id_size_key' AND pg_get_constraintdef(oid)='UNIQUE (product_id, size)'`);
 const existing=await c.query(`SELECT to_regclass('public.pos_sessions') IS NOT NULL OR to_regclass('public.product_images') IS NOT NULL OR to_regclass('public.pos_release_migrations') IS NOT NULL AS present`);
 const users=await c.query(`SELECT role,count(*)::int AS n FROM public.users GROUP BY role ORDER BY role`);
 const policies=await c.query(`SELECT tablename,policyname FROM pg_policies WHERE schemaname='public' ORDER BY tablename,policyname`);
 const objects=await c.query(`SELECT table_name,table_type FROM information_schema.tables WHERE table_schema='public' ORDER BY table_name`);
 const columns=await c.query(`SELECT column_name,data_type FROM information_schema.columns WHERE table_schema='public' AND table_name='returns'`);
 const expected={size:'text',cost:'numeric',item_discount:'numeric',return_amount:'numeric',due_adjusted_amount:'numeric',cash_refund_amount:'numeric',store_credit_amount:'numeric',exchange_balance_amount:'numeric',return_type:'text',reason:'text',item_condition:'text',restocked:'boolean',admin_override:'boolean',override_reason:'text'};
 const incompatible=columns.rows.filter(r=>expected[r.column_name]&&expected[r.column_name]!==r.data_type);
 const grants=await c.query(`SELECT table_name,grantee,privilege_type FROM information_schema.table_privileges WHERE table_schema='public' AND grantee IN ('anon','authenticated','PUBLIC') ORDER BY table_name,grantee,privilege_type`);
 const report={counts,invalidVariants:variants.rows[0].invalid,invalidStock:stock.rows[0].invalid,duplicateSkus:duplicate.rows[0].invalid,legacyConstraint:constraint.rows[0].n===1,alreadyMigrated:existing.rows[0].present,roles:users.rows,policies:policies.rows,objects:objects.rows,incompatibleReturnColumns:incompatible,publicGrantCount:grants.rows.length};
 report.unexpectedPublicObjects=objects.rows.filter(r=>!tables.includes(r.table_name));
 const ok=!report.unexpectedPublicObjects.length&&!report.invalidVariants&&!report.invalidStock&&!report.duplicateSkus&&report.legacyConstraint&&!report.alreadyMigrated&&!incompatible.length&&users.rows.some(r=>r.role==='admin')&&users.rows.every(r=>['admin','cashier'].includes(r.role));
 return {ok,report};
}
module.exports={preflight,tables};
