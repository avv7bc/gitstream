use super::{clickhouse, quoted, Engine, Result};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Section {
    Source,
    Arguments,
    Indexes,
    Keys,
    Triggers,
    Properties,
    Access,
    Relations,
}

pub fn objects(engine: Engine) -> &'static str {
    match engine {
        Engine::Postgres => r#"WITH namespaces AS (
          SELECT oid, nspname::text AS ns FROM pg_catalog.pg_namespace
          WHERE nspname !~ '^pg_' AND nspname <> 'information_schema'
            AND has_schema_privilege(oid, 'USAGE')
        ), relations AS (
          SELECT n.ns, c.oid, c.relname::text AS name, c.relkind
          FROM namespaces n JOIN pg_catalog.pg_class c ON c.relnamespace = n.oid
          WHERE c.relkind IN ('r','p','v','m','f','S','i','I')
        )
        SELECT ns AS schema, ns AS name, 'schema' AS kind, oid::text AS id, '' AS detail FROM namespaces
        UNION ALL
        SELECT ns, name, CASE relkind WHEN 'v' THEN 'view' WHEN 'm' THEN 'materialized'
            WHEN 'S' THEN 'sequence' WHEN 'f' THEN 'foreign' WHEN 'i' THEN 'index'
            WHEN 'I' THEN 'index' ELSE 'table' END, oid::text, '' FROM relations
        UNION ALL
        SELECT ns, proname, CASE WHEN prokind = 'p' THEN 'procedure' ELSE 'function' END,
            p.oid::text, pg_get_function_identity_arguments(p.oid)
          FROM namespaces n JOIN pg_catalog.pg_proc p ON p.pronamespace = n.oid
          WHERE prokind IN ('p','f','w')
        UNION ALL
        SELECT ns, tgname, 'trigger', t.oid::text, r.name FROM relations r
            JOIN pg_catalog.pg_trigger t ON t.tgrelid = r.oid WHERE NOT t.tgisinternal
        UNION ALL
        SELECT ns, typname, 'type', t.oid::text, '' FROM namespaces n
          JOIN pg_catalog.pg_type t ON t.typnamespace = n.oid
          WHERE typtype IN ('d','e','r') OR (typtype = 'c' AND EXISTS (
            SELECT 1 FROM pg_catalog.pg_class WHERE oid = t.typrelid AND relkind = 'c'))
        ORDER BY 1, 3, 2, 4"#,
        Engine::Clickhouse => r#"SELECT name AS schema, name, 'schema' AS kind, '' AS id, engine AS detail
            FROM system.databases WHERE name NOT IN ('system', 'information_schema', 'INFORMATION_SCHEMA')
            UNION ALL
            SELECT database, name, multiIf(engine IN ('View','LiveView','WindowView'), 'view',
                engine='MaterializedView','materialized',engine='Dictionary','dictionary','table'), '', engine
            FROM system.tables WHERE database NOT IN ('system','information_schema','INFORMATION_SCHEMA')
                AND is_temporary = 0
            UNION ALL
            SELECT currentDatabase(), name, 'function', '', '' FROM system.functions WHERE origin='SQLUserDefined'"#,
        Engine::Sqlite => "SELECT 'main' AS schema, name, type AS kind, '' AS id, tbl_name AS detail FROM sqlite_schema
            WHERE type IN ('table','view','index','trigger') AND name NOT GLOB 'sqlite_*' ORDER BY name, type",
    }
}

fn pg(value: &str) -> String {
    format!("E{}", quoted(&value.replace('\\', "\\\\")))
}

pub fn columns(engine: Engine, schema: &str, table: &str) -> String {
    match engine {
        Engine::Postgres => format!(
            "SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type,
                NOT a.attnotnull AS nullable, pg_get_expr(d.adbin, d.adrelid) AS default_value,
                EXISTS (SELECT 1 FROM pg_catalog.pg_constraint k WHERE k.conrelid=c.oid
                    AND k.contype='p' AND a.attnum=ANY(k.conkey)) AS pk,
                a.attidentity AS identity, col_description(c.oid,a.attnum) AS comment
             FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON c.relnamespace=n.oid
             JOIN pg_catalog.pg_attribute a ON c.oid=a.attrelid
             LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum
             WHERE n.nspname={} AND c.relname={} AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum",
            pg(schema),pg(table)),
        Engine::Clickhouse => format!(
            "SELECT name, type, default_kind, default_expression, is_in_sorting_key, comment FROM system.columns
             WHERE database = '{}' AND table = '{}' ORDER BY position",
            clickhouse::escape_string(schema),clickhouse::escape_string(table)),
        Engine::Sqlite => format!(
            "SELECT name, type, NOT [notnull] AS nullable, dflt_value AS default_value, pk, hidden FROM pragma_table_xinfo({})",
            quoted(table)),
    }
}

pub fn details(
    engine: Engine,
    section: Section,
    schema: &str,
    name: &str,
    kind: &str,
    id: Option<u32>,
) -> Result<String> {
    use Section::*;
    let sql = match engine {
        Engine::Sqlite => {
            let table = quoted(name);
            match section {
                Source => format!("WITH RECURSIVE chunks(s,pos) AS (
                    SELECT sql,1 FROM sqlite_schema WHERE name={table} AND type={}
                    UNION ALL SELECT s,pos+2000 FROM chunks WHERE length(s)>=pos+2000)
                    SELECT substr(s,pos,2000) AS source FROM chunks ORDER BY pos",quoted(kind)),
                Indexes => format!("SELECT name, [unique], origin, partial FROM pragma_index_list({table})"),
                Relations => {
                    let relation_filter = if kind == "schema" { "TRUE".to_owned() } else { format!("s.name={table} OR fk.[table]={table} COLLATE NOCASE") };
                    format!("SELECT s.name || ':' || fk.id AS constraint_id,
                    'main' AS child_schema, s.name AS child_table, fk.[from] AS child_column,
                    'main' AS parent_schema, fk.[table] AS parent_table, coalesce(fk.[to], pk.name) AS parent_column
                    FROM sqlite_schema AS s JOIN pragma_foreign_key_list(s.name) AS fk
                    LEFT JOIN pragma_table_info(fk.[table]) AS pk ON pk.pk=fk.seq+1
                    WHERE s.type='table' AND ({relation_filter})
                    ORDER BY s.name, fk.id, fk.seq")
                },
                Keys => format!("SELECT id, seq, [from], [table], [to], on_update, on_delete FROM pragma_foreign_key_list({table})"),
                Triggers => format!("SELECT name, sql FROM sqlite_schema WHERE type='trigger' AND tbl_name={table}"),
                _ => return Err("Unsupported SQLite object section".into()),
            }
        }
        Engine::Clickhouse => {
            let db = clickhouse::escape_string(schema);
            let name = clickhouse::escape_string(name);
            match section {
                Source => {
                    let source = if kind == "function" {
                        format!("SELECT create_query AS body FROM system.functions WHERE name='{name}' AND origin='SQLUserDefined'")
                    } else {
                        format!("SELECT create_table_query AS body FROM system.tables WHERE database='{db}' AND name='{name}'")
                    };
                    format!("SELECT substringUTF8(body, pos+1, 2000) AS source FROM ({source})
                        ARRAY JOIN range(0, lengthUTF8(body), 2000) AS pos ORDER BY pos")
                }
                Indexes => format!("SELECT name, type_full, expr, granularity FROM system.data_skipping_indices WHERE database='{db}' AND table='{name}'"),
                Properties => format!("SELECT engine, sorting_key, partition_key, primary_key, total_rows, total_bytes, comment
                    FROM system.tables WHERE database='{db}' AND name='{name}'"),
                _ => return Err("Unsupported ClickHouse object section".into()),
            }
        }
        Engine::Postgres => {
            let id = id.ok_or("Missing PostgreSQL object ID")?;
            match section {
                Arguments => format!("SELECT coalesce(p.proargnames[a.n], '') AS name,
                    format_type(a.typ, NULL) AS type, coalesce(p.proargmodes[a.n], 'i') AS mode,
                    count(*) FILTER (WHERE coalesce(p.proargmodes[a.n], 'i') IN ('i','b','v'))
                        OVER (ORDER BY a.n) > p.pronargs - p.pronargdefaults AS optional,
                    EXISTS (SELECT FROM pg_catalog.pg_proc peer WHERE peer.pronamespace=p.pronamespace
                        AND peer.proname=p.proname AND peer.oid<>p.oid) AS overloaded
                    FROM pg_catalog.pg_proc p CROSS JOIN LATERAL
                    unnest(coalesce(p.proallargtypes,p.proargtypes::oid[])) WITH ORDINALITY AS a(typ,n)
                    WHERE p.oid={id} ORDER BY a.n"),
                Source if kind == "table" => include_str!("table_ddl.sql").replace("__OID__", &id.to_string()),
                Source => {
                    let body = match kind {
                        "function" | "procedure" => format!("pg_get_functiondef({id})"),
                        "index" => format!("pg_get_indexdef({id})"),
                        "trigger" => format!("pg_get_triggerdef({id}, true)"),
                        "view" | "materialized" => format!("pg_get_viewdef({id}, true)"),
                        _ => return Err("Unsupported PostgreSQL definition".into()),
                    };
                    format!("WITH definition AS (SELECT {body} AS body)
                        SELECT substr(body, pos, 2000) AS source FROM definition,
                        generate_series(1, length(body), 2000) AS pos ORDER BY pos")
                }
                Indexes => format!("SELECT indexrelid::regclass AS name, indisunique AS unique_index, indisprimary AS pk,
                    pg_get_indexdef(indexrelid) AS definition FROM pg_catalog.pg_index WHERE indrelid={id} ORDER BY 1"),
                Relations => {
                    let relation_filter = if kind == "schema" {
                        format!("ns.oid={id} OR ps.oid={id}")
                    } else {
                        format!("k.conrelid={id} OR k.confrelid={id}")
                    };
                    format!("SELECT k.oid AS constraint_id, ns.nspname AS child_schema, c.relname AS child_table,
                    a.attname AS child_column, ps.nspname AS parent_schema, p.relname AS parent_table, b.attname AS parent_column
                    FROM pg_catalog.pg_constraint k
                    JOIN pg_catalog.pg_class c ON c.oid=k.conrelid
                    JOIN pg_catalog.pg_class p ON p.oid=k.confrelid
                    JOIN pg_catalog.pg_namespace ns ON ns.oid=c.relnamespace
                    JOIN pg_catalog.pg_namespace ps ON ps.oid=p.relnamespace
                    CROSS JOIN LATERAL generate_subscripts(k.conkey, 1) AS i
                    JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid AND a.attnum=k.conkey[i]
                    JOIN pg_catalog.pg_attribute b ON b.attrelid=p.oid AND b.attnum=k.confkey[i]
                    WHERE k.contype='f' AND ({relation_filter}) ORDER BY k.oid, i")
                },
                Keys => format!("SELECT conname AS name, pg_get_constraintdef(oid,true) AS definition,
                    convalidated AS validated FROM pg_catalog.pg_constraint WHERE conrelid={id} ORDER BY 1"),
                Triggers => format!("SELECT tgname AS name, tgenabled AS enabled, pg_get_triggerdef(oid,true) AS definition
                    FROM pg_catalog.pg_trigger WHERE tgrelid={id} AND NOT tgisinternal ORDER BY 1"),
                Access => format!("SELECT grantee, privilege_type, is_grantable FROM information_schema.table_privileges
                    WHERE table_schema={} AND table_name={} ORDER BY 1,2",pg(schema),pg(name)),
                Properties => match kind {
                    "procedure" | "function" => format!("SELECT pg_get_function_arguments(p.oid) AS arguments,
                        pg_get_function_result(p.oid) AS result, l.lanname AS language,
                        pg_get_userbyid(p.proowner) AS owner, p.prosecdef AS security_definer,
                        obj_description(p.oid, 'pg_proc') AS comment FROM pg_catalog.pg_proc p
                        JOIN pg_catalog.pg_language l ON p.prolang=l.oid WHERE p.oid={id}"),
                    "type" => format!("SELECT typname AS name, typtype AS kind, pg_get_userbyid(typowner) AS owner,
                        format_type(NULLIF(typbasetype,0),typtypmod) AS base_type,
                        (SELECT string_agg(enumlabel, ', ' ORDER BY enumsortorder) FROM pg_catalog.pg_enum WHERE enumtypid={id}) AS labels
                        FROM pg_catalog.pg_type WHERE oid={id}"),
                    "sequence" => format!("SELECT seqstart, seqincrement, seqmin, seqmax, seqcache, seqcycle
                        FROM pg_catalog.pg_sequence WHERE seqrelid={id}"),
                    "schema" => format!("SELECT nspname AS name, pg_get_userbyid(nspowner) AS owner,
                        obj_description(oid, 'pg_namespace') AS comment FROM pg_catalog.pg_namespace WHERE oid={id}"),
                    _ => format!("SELECT relname AS name, pg_get_userbyid(relowner) AS owner, reltuples AS estimated_rows,
                        pg_total_relation_size(oid) AS bytes, obj_description(oid,'pg_class') AS comment
                        FROM pg_catalog.pg_class WHERE oid={id}"),
                },
            }
        }
    };
    Ok(sql)
}

pub fn search(engine: Engine, term: &str, offset: usize) -> Result<String> {
    let term = term.trim();
    if term.is_empty() || term.len() > 1024 || term.contains('\0') {
        return Err("Invalid search text".into());
    }
    let catalog = objects(engine);
    let condition = match engine {
        Engine::Postgres => format!(r#"strpos(lower(concat_ws(' ',o.schema,o.name,o.detail,
            CASE WHEN o.kind IN ('function','procedure') THEN
                concat_ws(' ',obj_description(o.id::oid,'pg_proc'),pg_get_functiondef(o.id::oid))
            WHEN o.kind='schema' THEN obj_description(o.id::oid,'pg_namespace')
            WHEN o.kind='trigger' THEN concat_ws(' ',pg_get_triggerdef(o.id::oid),obj_description(o.id::oid,'pg_trigger'))
            WHEN o.kind='type' THEN obj_description(o.id::oid,'pg_type')
            ELSE concat_ws(' ',obj_description(o.id::oid,'pg_class'),
                CASE WHEN o.kind IN ('view','materialized') THEN pg_get_viewdef(o.id::oid)
                     WHEN o.kind='index' THEN pg_get_indexdef(o.id::oid) END,
                (SELECT string_agg(concat_ws(' ',a.attname,col_description(a.attrelid,a.attnum)), ' ')
                 FROM pg_catalog.pg_attribute a WHERE a.attrelid=o.id::oid AND a.attnum>0 AND NOT a.attisdropped))
            END)),lower({}))>0"#,pg(term)),
        Engine::Sqlite => format!("EXISTS (SELECT 1 FROM sqlite_schema s WHERE s.name=o.name AND instr(lower(s.name||' '||coalesce(s.sql,'')),lower({}))>0)",quoted(term)),
        Engine::Clickhouse => {
            let term = clickhouse::escape_string(term);
            format!("positionCaseInsensitiveUTF8(concat(o.schema,'.',o.name),'{term}')>0
                OR (o.schema,o.name) IN (SELECT database,name FROM system.tables
                    WHERE positionCaseInsensitiveUTF8(concat(create_table_query,' ',comment),'{term}')>0
                    UNION ALL SELECT database,table FROM system.columns
                    WHERE positionCaseInsensitiveUTF8(concat(name,' ',comment),'{term}')>0)
                OR (o.kind='function' AND o.name IN (SELECT name FROM system.functions
                    WHERE origin='SQLUserDefined' AND positionCaseInsensitiveUTF8(create_query,'{term}')>0))")
        }
    };
    Ok(format!(
        "SELECT * FROM ({catalog}) o WHERE {condition} ORDER BY 1,3,2,4 LIMIT {} OFFSET {offset}",
        super::MAX_ROWS + 1
    ))
}
