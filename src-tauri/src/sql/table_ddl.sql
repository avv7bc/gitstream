WITH target AS (
    SELECT c.*, format('%I.%I', n.nspname, c.relname) AS fq
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE c.oid=__OID__ AND c.relkind IN ('r','p')
), fields AS (
    SELECT a.*, pg_get_expr(d.adbin,d.adrelid) AS expr, col_description(a.attrelid,a.attnum) AS note
    FROM target t JOIN pg_catalog.pg_attribute a ON a.attrelid=t.oid
    LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
    WHERE a.attnum>0 AND NOT a.attisdropped
), owned AS (
    SELECT a.attname, format('%I.%I',ns.nspname,c.relname) AS seq, dep.deptype, s.*
    FROM fields a JOIN pg_catalog.pg_depend dep ON dep.refobjid=a.attrelid AND dep.refobjsubid=a.attnum
        AND dep.classid='pg_class'::regclass AND dep.refclassid='pg_class'::regclass AND dep.deptype IN ('a','i')
    JOIN pg_catalog.pg_class c ON c.oid=dep.objid
    JOIN pg_catalog.pg_namespace ns ON ns.oid=c.relnamespace
    JOIN pg_catalog.pg_sequence s ON s.seqrelid=c.oid
), dependencies AS (
    SELECT DISTINCT format('%I.%I', ns.nspname, rel.relname) AS name
    FROM target t JOIN pg_catalog.pg_constraint k ON k.conrelid=t.oid AND k.contype='f'
    JOIN pg_catalog.pg_class rel ON rel.oid=k.confrelid AND rel.oid<>t.oid
    JOIN pg_catalog.pg_namespace ns ON ns.oid=rel.relnamespace
    UNION
    SELECT DISTINCT format('%I.%I',ns.nspname,p.proname) || '(' || pg_get_function_identity_arguments(p.oid) || ')'
    FROM target t JOIN pg_catalog.pg_trigger g ON g.tgrelid=t.oid AND NOT g.tgisinternal
    JOIN pg_catalog.pg_proc p ON p.oid=g.tgfoid
    JOIN pg_catalog.pg_namespace ns ON ns.oid=p.pronamespace
    UNION
    SELECT DISTINCT format_type(a.atttypid,NULL)
    FROM fields a JOIN pg_catalog.pg_type ty ON ty.oid=a.atttypid
    WHERE ty.typnamespace<>'pg_catalog'::regnamespace
), grants AS (
    SELECT t.fq, t.relowner, a.* FROM target t, LATERAL aclexplode(t.relacl) a
), lines AS (
    SELECT 1 AS ord, '-- Requires: ' || replace(replace(name,chr(10),' '),chr(13),' ') AS line FROM dependencies
    UNION ALL
    SELECT 10, format('CREATE SEQUENCE %s AS %s INCREMENT BY %s MINVALUE %s MAXVALUE %s START WITH %s CACHE %s %s;',
        seq,seqtypid::regtype,seqincrement,seqmin,seqmax,seqstart,seqcache,CASE WHEN seqcycle THEN 'CYCLE' ELSE 'NO CYCLE' END)
    FROM owned WHERE deptype='a'
    UNION ALL
    SELECT 20, format('CREATE %sTABLE %s (%s%s%s)%s%s;',
        CASE WHEN t.relpersistence='u' THEN 'UNLOGGED ' ELSE '' END, t.fq, E'\n',
        (SELECT string_agg(format('    %I %s%s%s%s', a.attname,format_type(a.atttypid,a.atttypmod),
            CASE WHEN a.attcollation<>ty.typcollation THEN ' COLLATE '||a.attcollation::regcollation::text ELSE '' END,
            CASE WHEN a.attidentity<>'' THEN
                format(' GENERATED %s AS IDENTITY (INCREMENT BY %s MINVALUE %s MAXVALUE %s START WITH %s CACHE %s %s)',
                    CASE WHEN a.attidentity='a' THEN 'ALWAYS' ELSE 'BY DEFAULT' END,
                    o.seqincrement,o.seqmin,o.seqmax,o.seqstart,o.seqcache,CASE WHEN o.seqcycle THEN 'CYCLE' ELSE 'NO CYCLE' END)
                 WHEN a.attgenerated<>'' THEN ' GENERATED ALWAYS AS ('||a.expr||') STORED'
                 WHEN a.expr LIKE 'nextval(%' AND EXISTS (SELECT FROM owned o WHERE o.attname=a.attname)
                    THEN format(' DEFAULT nextval(%L::regclass)',(SELECT seq FROM owned o WHERE o.attname=a.attname))
                 WHEN a.expr IS NOT NULL THEN ' DEFAULT '||a.expr ELSE '' END,
            CASE WHEN a.attnotnull THEN ' NOT NULL' ELSE '' END), E',\n' ORDER BY a.attnum)
            FROM fields a JOIN pg_catalog.pg_type ty ON ty.oid=a.atttypid
            LEFT JOIN owned o ON o.attname=a.attname AND o.deptype='i'), E'\n',
        CASE WHEN relkind='p' THEN ' PARTITION BY '||pg_get_partkeydef(t.oid) ELSE '' END,
        CASE WHEN reloptions IS NULL THEN '' ELSE ' WITH ('||array_to_string(reloptions,', ')||')' END)
    FROM target t
    UNION ALL SELECT 25, format('ALTER SEQUENCE %s OWNED BY %s.%I;',seq,fq,attname) FROM target,owned WHERE deptype='a'
    UNION ALL SELECT CASE WHEN k.contype='f' THEN 40 ELSE 30 END,
        format('ALTER TABLE %s ADD CONSTRAINT %I %s;',t.fq,k.conname,pg_get_constraintdef(k.oid))
        FROM target t JOIN pg_catalog.pg_constraint k ON k.conrelid=t.oid WHERE k.contype IN ('p','u','f','c','x')
    UNION ALL SELECT 35, pg_get_indexdef(i.indexrelid)||';' FROM target t JOIN pg_catalog.pg_index i ON i.indrelid=t.oid
        WHERE NOT EXISTS (SELECT FROM pg_catalog.pg_constraint k WHERE k.conindid=i.indexrelid AND k.contype IN ('u','p','x'))
    UNION ALL SELECT 50, pg_get_triggerdef(g.oid)||';' FROM target t JOIN pg_catalog.pg_trigger g ON g.tgrelid=t.oid WHERE NOT g.tgisinternal
    UNION ALL SELECT 60, format('COMMENT ON TABLE %s IS %L;',fq,obj_description(oid,'pg_class')) FROM target
        WHERE obj_description(oid,'pg_class') IS NOT NULL
    UNION ALL SELECT 61, format('COMMENT ON COLUMN %s.%I IS %L;',fq,attname,note) FROM target,fields WHERE note IS NOT NULL
    UNION ALL SELECT 70, format('ALTER TABLE %s OWNER TO %I;',fq,pg_get_userbyid(relowner)) FROM target
    UNION ALL SELECT 80, format('GRANT %s ON TABLE %s TO %s%s;',privilege_type,fq,
        CASE WHEN grantee=0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(grantee)) END,
        CASE WHEN is_grantable THEN ' WITH GRANT OPTION' ELSE '' END) FROM grants WHERE grantee<>relowner
)
SELECT string_agg(line,E'\n' ORDER BY ord,line) AS source FROM lines
