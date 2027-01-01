use super::*;

fn sqlite_profile(path: &std::path::Path) -> Profile {
    Profile {
        id: "local-sqlite".into(),
        engine: Engine::Sqlite,
        host: None,
        port: None,
        database: None,
        user: None,
        path: Some(path.to_string_lossy().into_owned()),
        security: Security::Off,
        read_only: true,
        saved_password: false,
        ssh: None,
        master: None,
        namespace: None,
    }
}

fn query(sql: &str) -> Operation {
    Operation::Query { sql: sql.into() }
}

#[tokio::test]
async fn sqlite_preserves_values_and_read_only_mode() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("orders #1.sqlite");
    let connection = rusqlite::Connection::open(&path).unwrap();
    connection.execute_batch("CREATE TABLE sample (id INTEGER, name TEXT); INSERT INTO sample VALUES (1, 'one'), (2, NULL);").unwrap();

    let mut profile = sqlite_profile(&path);
    let cancel = CancellationToken::new;
    let result = execute(
        &profile,
        None,
        None,
        query("SELECT * FROM sample ORDER BY id"),
        cancel(),
    )
    .await
    .unwrap();
    assert_eq!(
        result.rows,
        vec![
            vec![Some("1".into()), Some("one".into())],
            vec![Some("2".into()), None]
        ]
    );
    assert!(execute(
        &profile,
        None,
        None,
        query("INSERT INTO sample VALUES (3, 'three')"),
        cancel()
    )
    .await
    .is_err());
    assert!(
        execute(&profile, None, None, query("SELECT 1; SELECT 2;"), cancel())
            .await
            .is_err()
    );

    profile.read_only = false;
    let result = execute(
        &profile,
        None,
        None,
        query("INSERT INTO sample VALUES (3, 'three')"),
        cancel(),
    )
    .await
    .unwrap();
    assert_eq!(result.affected, Some(1));
    profile.path = Some(
        dir.path()
            .join("absent.sqlite")
            .to_string_lossy()
            .into_owned(),
    );
    let probe = serde_json::from_str(r#"{"kind":"probe"}"#).unwrap();
    assert!(execute(&profile, None, None, probe, cancel())
        .await
        .is_err());
    assert!(!dir.path().join("absent.sqlite").exists());
}

#[tokio::test]
async fn sqlite_creates_a_database_on_explicit_test_or_connection() {
    let dir = tempfile::tempdir().unwrap();
    for kind in ["probe", "objects"] {
        let path = dir.path().join(format!("new #1 {kind}.sqlite"));
        let mut profile = sqlite_profile(&path);
        let connect = || {
            serde_json::from_value(serde_json::json!({
                "kind": kind, "createIfMissing": true
            }))
            .unwrap()
        };
        let cancel = CancellationToken::new;
        assert!(execute(&profile, None, None, connect(), cancel())
            .await
            .is_err());
        assert!(!path.exists());

        profile.read_only = false;
        execute(&profile, None, None, connect(), cancel())
            .await
            .unwrap();
        assert!(std::fs::read(&path)
            .unwrap()
            .starts_with(b"SQLite format 3\0"));
        execute(
            &profile,
            None,
            None,
            query("CREATE TABLE sample AS SELECT 42 AS value"),
            cancel(),
        )
        .await
        .unwrap();
        execute(&profile, None, None, connect(), cancel())
            .await
            .unwrap();
        let data = execute(
            &profile,
            None,
            None,
            query("SELECT value FROM sample"),
            cancel(),
        )
        .await
        .unwrap();
        assert_eq!(data.rows[0][0].as_deref(), Some("42"));
    }
}

#[tokio::test]
async fn ssh_probe_validates_only_ssh_and_supports_cancellation() {
    let mut ssh: Ssh =
        serde_json::from_str(r#"{"host":"localhost","port":22,"user":"dev","auth":"agent"}"#)
            .unwrap();
    let cancel = CancellationToken::new();
    cancel.cancel();
    assert_eq!(
        transport::probe_ssh(&ssh, None, &cancel).await.unwrap_err(),
        CANCELLED
    );

    ssh.auth = SshAuth::Key;
    assert!(ssh.validate().is_err());
    ssh.key_path = Some("id_ed25519".into());
    assert!(ssh.validate().is_ok());
    ssh.host = "-invalid".into();
    assert!(ssh.validate().is_err());
    ssh.host = "localhost".into();
    ssh.port = 0;
    assert!(ssh.validate().is_err());
}

#[derive(Deserialize)]
struct Fixture {
    profile: Profile,
    password: Option<String>,
}

#[tokio::test]
#[ignore = "requires six real database/SSH fixtures supplied through GITSTREAM_SQL_FIXTURE"]
async fn live_connections() {
    let path = std::env::var("GITSTREAM_SQL_FIXTURE").expect("SQL fixture file");
    let fixtures: Vec<Fixture> = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    assert_eq!(fixtures.len(), 6);

    let state = commands::SqlState::default();
    for fixture in fixtures {
        let mut profile = fixture.profile;
        if let Some(ssh) = &profile.ssh {
            transport::probe_ssh(ssh, None, &CancellationToken::new())
                .await
                .unwrap();
        }
        profile.master = state.ssh_master(&profile).unwrap();
        let password = fixture.password.as_deref();
        let call = |operation| {
            execute(
                &profile,
                password,
                None,
                operation,
                CancellationToken::new(),
            )
        };
        let schema = match profile.engine {
            Engine::Postgres => "public",
            Engine::Clickhouse => profile.database(),
            Engine::Sqlite => "main",
        };
        let enabled = call(Operation::Probe {
            create_if_missing: false,
        })
        .await
        .unwrap_or_else(|error| panic!("{} probe: {error}", profile.id));
        assert_eq!(enabled.rows[0][0].as_deref(), Some("1"));
        let objects = call(Operation::Objects {
            offset: 0,
            create_if_missing: false,
        })
        .await
        .unwrap_or_else(|error| panic!("{} objects: {error}", profile.id));
        assert!(objects
            .rows
            .iter()
            .any(|row| row[0].as_deref() == Some(schema) && row[1].as_deref() == Some("sample")));
        let columns = call(Operation::Columns {
            schema: schema.into(),
            table: "sample".into(),
        })
        .await
        .unwrap_or_else(|error| panic!("{} columns: {error}", profile.id));
        assert_eq!(columns.rows[1][0].as_deref(), Some("name"));
        let result = call(query("SELECT name FROM sample ORDER BY id LIMIT 2"))
            .await
            .unwrap_or_else(|error| panic!("{} query: {error}", profile.id));
        assert_eq!(
            result.rows,
            vec![vec![Some("one".into())], vec![Some("two".into())]]
        );
        assert!(call(query("DELETE FROM sample WHERE id = -100"))
            .await
            .is_err());
        let cancel = CancellationToken::new();
        let sleep = match profile.engine {
            Engine::Postgres => "SELECT pg_sleep(10)",
            Engine::Clickhouse => "SELECT sleep(3)",
            Engine::Sqlite => "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<1000000000) SELECT sum(i) FROM n",
        };
        let token = cancel.clone();
        let task = async move {
            tokio::time::sleep(Duration::from_millis(250)).await;
            token.cancel();
        };
        let (stopped, ()) = tokio::join!(
            execute(&profile, password, None, query(sleep), cancel),
            task
        );
        assert!(
            matches!(stopped, Err(error) if error == CANCELLED),
            "{} did not cancel",
            profile.id
        );
        println!(
            "{} probe, objects, columns, query, read-only and cancellation passed",
            profile.id
        );
    }
}

#[tokio::test]
async fn sqlite_stops_large_reads_on_writable_sources_and_finishes_returning() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("writable.sqlite");
    let connection = rusqlite::Connection::open(&path).unwrap();
    connection
        .execute_batch("CREATE TABLE sink (id INTEGER)")
        .unwrap();
    let mut profile = sqlite_profile(&path);
    profile.read_only = false;
    let insert = "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<2000)
        INSERT INTO sink SELECT i FROM n RETURNING id";
    let result = execute(
        &profile,
        None,
        None,
        query(insert),
        CancellationToken::new(),
    )
    .await
    .unwrap();
    assert!(result.truncated);
    assert_eq!(result.rows.len(), MAX_ROWS);
    let count: usize = connection
        .query_row("SELECT count(*) FROM sink", [], |row| row.get(0))
        .unwrap();
    assert_eq!(count, 2000);
    let result = execute(
        &profile,
        None,
        None,
        query(LIMITED_SQLITE),
        CancellationToken::new(),
    )
    .await
    .unwrap();
    assert!(result.truncated);
    assert_eq!(result.rows.len(), MAX_ROWS);
}

const LIMITED_SQLITE: &str =
    "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<10000)
    SELECT CASE WHEN i=9999 THEN abs(-9223372036854775808) ELSE i END FROM n";

#[tokio::test]
#[ignore = "requires six real database/SSH fixtures supplied through GITSTREAM_SQL_FIXTURE"]
async fn live_result_limits() {
    let path = std::env::var("GITSTREAM_SQL_FIXTURE").unwrap();
    let fixtures: Vec<Fixture> = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    let mut errors = Vec::new();
    for mut fixture in fixtures {
        let sql = match fixture.profile.engine {
            Engine::Postgres => "SELECT 1/(i-99999) FROM generate_series(1,100000) i",
            Engine::Clickhouse => "SELECT number, repeat('x', 500) FROM numbers(250000)",
            Engine::Sqlite => {
                fixture.profile.read_only = false;
                LIMITED_SQLITE
            }
        };
        match execute(
            &fixture.profile,
            fixture.password.as_deref(),
            None,
            query(sql),
            CancellationToken::new(),
        )
        .await
        {
            Ok(result) if result.truncated && result.rows.len() == MAX_ROWS => {}
            Ok(result) => errors.push(format!(
                "{}: {} rows",
                fixture.profile.id,
                result.rows.len()
            )),
            Err(error) => errors.push(format!("{}: {error}", fixture.profile.id)),
        }
    }
    assert!(errors.is_empty(), "{errors:?}");
}

#[tokio::test]
async fn sqlite_catalog_pages_cross_the_query_limit() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("catalog.sqlite");
    let connection = rusqlite::Connection::open(&path).unwrap();
    let script = (0..=MAX_ROWS)
        .map(|index| format!("CREATE TABLE t{index:04}(id int);"))
        .collect::<String>();
    connection
        .execute_batch(&format!("BEGIN;{script}COMMIT;"))
        .unwrap();
    let profile = sqlite_profile(&path);
    for (offset, expected, truncated) in [(0, MAX_ROWS, true), (MAX_ROWS, 1, false)] {
        let op =
            serde_json::from_value(serde_json::json!({"kind":"objects", "offset":offset})).unwrap();
        let result = execute(&profile, None, None, op, CancellationToken::new())
            .await
            .unwrap();
        assert_eq!(result.rows.len(), expected);
        assert_eq!(result.rows[0][1], Some(format!("t{offset:04}")));
        assert_eq!(result.truncated, truncated);
    }
}

#[tokio::test]
#[ignore = "requires a ClickHouse SSH source in GITSTREAM_SQL_FIXTURE"]
async fn live_clickhouse_reuses_tunnel() {
    let path = std::env::var("GITSTREAM_SQL_FIXTURE").unwrap();
    let fixtures: Vec<Fixture> = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    let fixture = fixtures
        .into_iter()
        .find(|f| f.profile.engine == Engine::Clickhouse && f.profile.ssh.is_some())
        .unwrap();
    let mut profile = fixture.profile;
    let state = commands::SqlState::default();
    profile.master = state.ssh_master(&profile).unwrap();
    let port = || {
        execute(
            &profile,
            fixture.password.as_deref(),
            None,
            query("SELECT port FROM system.processes WHERE query_id = currentQueryID()"),
            CancellationToken::new(),
        )
    };
    let first = port().await.unwrap().rows;
    assert_eq!(first.len(), 1);
    assert_eq!(first, port().await.unwrap().rows);
    let other = state.ssh_master(&profile).unwrap().unwrap();
    assert!(Arc::ptr_eq(profile.master.as_ref().unwrap(), &other));
    profile.ssh.as_mut().unwrap().forward_only = true;
    assert!(!Arc::ptr_eq(
        &other,
        &state.ssh_master(&profile).unwrap().unwrap()
    ));
}

#[tokio::test]
async fn sqlite_studio_catalog_and_full_source() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("studio.sqlite");
    let db = rusqlite::Connection::open(&path).unwrap();
    let value = "строка".repeat(1500);
    db.execute_batch(&format!(
        "CREATE TABLE sample(id INTEGER PRIMARY KEY, label TEXT);
        CREATE VIEW [a'b] AS SELECT '{value}' AS label;
        CREATE INDEX ix ON sample(label);
        CREATE TRIGGER tr AFTER INSERT ON sample BEGIN SELECT 1; END;"
    ))
    .unwrap();
    let profile = sqlite_profile(&path);
    let load = |data| {
        execute(
            &profile,
            None,
            None,
            serde_json::from_value(data).unwrap(),
            CancellationToken::new(),
        )
    };
    let objects = load(serde_json::json!({"kind":"objects"})).await.unwrap();
    for kind in ["table", "view", "index", "trigger"] {
        assert!(objects
            .rows
            .iter()
            .any(|row| row[2].as_deref() == Some(kind)));
    }
    let source = load(serde_json::json!({"kind":"details", "section":"source", "schema":"main", "table":"a'b", "objectKind":"view"})).await.unwrap();
    let sql = source
        .rows
        .iter()
        .map(|r| r[0].as_deref().unwrap())
        .collect::<String>();
    assert_eq!(
        sql,
        format!("CREATE VIEW [a'b] AS SELECT '{value}' AS label")
    );
    let indexes = load(serde_json::json!({"kind":"details", "section":"indexes", "schema":"main", "table":"sample", "objectKind":"table"})).await.unwrap();
    assert_eq!(indexes.rows[0][0].as_deref(), Some("ix"));
}

#[tokio::test]
async fn sqlite_studio_foreign_keys_include_inbound_and_implicit_composite_keys() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("relations.sqlite");
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute_batch(
        "CREATE TABLE parent (a TEXT, b INTEGER, PRIMARY KEY (a, b));
        CREATE TABLE child (c TEXT, d INTEGER, FOREIGN KEY (c, d) REFERENCES parent);",
    )
    .unwrap();
    for name in ["parent", "child"] {
        let op = serde_json::from_value(serde_json::json!({"kind":"details","section":"relations","schema":"main","table":name,"objectKind":"table"})).unwrap();
        let data = execute(
            &sqlite_profile(&path),
            None,
            None,
            op,
            CancellationToken::new(),
        )
        .await
        .unwrap();
        assert_eq!(data.rows.len(), 2);
        assert_eq!(data.rows[0][3].as_deref(), Some("c"));
        assert_eq!(data.rows[1][6].as_deref(), Some("b"));
    }
}

#[tokio::test]
#[ignore = "requires disposable SQL/SSH fixtures supplied through GITSTREAM_SQL_FIXTURE"]
async fn live_scripts_search_and_streaming() {
    let path = std::env::var("GITSTREAM_SQL_FIXTURE").unwrap();
    let fixtures: Vec<Fixture> = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    let dir = tempfile::tempdir().unwrap();
    for fixture in fixtures {
        let mut p = fixture.profile;
        let password = fixture.password.as_deref();
        let token = CancellationToken::new();
        let result = execute(
            &p,
            password,
            None,
            Operation::Search {
                term: "name".into(),
                offset: 0,
            },
            token.clone(),
        )
        .await
        .unwrap();
        assert!(
            result
                .rows
                .iter()
                .any(|r| r[1].as_deref() == Some("sample")),
            "{}",
            p.id
        );
        let path = dir.path().join("test.csv");
        let sql = match p.engine {
            Engine::Postgres => "SELECT n, NULL AS blank, '' AS empty FROM generate_series(1,2010) n",
            Engine::Clickhouse => "SELECT number, NULL AS blank, '' AS empty FROM numbers(2010)",
            Engine::Sqlite => "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<2010) SELECT i,NULL AS blank,'' AS empty FROM n",
        };
        let params = ConnectionParams {
            profile: &p,
            password,
            askpass: None,
        };
        let report = export::run(
            params,
            sql.into(),
            path.clone(),
            "\\N".into(),
            None,
            None,
            &token,
        )
        .await
        .unwrap();
        assert_eq!(report.affected, Some(2010));
        let content = std::fs::read_to_string(&path).unwrap();
        assert_eq!(content.lines().count(), 2011);
        assert!(content.ends_with(",\\N,\"\""));
        assert!(export::run(
            params,
            "SELECT * FROM missing_fixture_123".into(),
            path.clone(),
            "NULL".into(),
            None,
            None,
            &token
        )
        .await
        .is_err());
        assert_eq!(std::fs::read_to_string(path).unwrap(), content);
        if p.engine != Engine::Clickhouse {
            p.read_only = false;
            let sessions = session::Sessions::default();
            let run = |open, sql: &str| {
                sessions.run(
                    ConnectionParams {
                        profile: &p,
                        password,
                        askpass: None,
                    },
                    "tab".into(),
                    open,
                    sql.into(),
                    token.clone(),
                )
            };
            run(true, "CREATE TEMP TABLE draft (id int)").await.unwrap();
            for statement in [
                "BEGIN",
                "INSERT INTO draft VALUES(1)",
                "SAVEPOINT first",
                "INSERT INTO draft VALUES(2)",
                "ROLLBACK TO first",
                "COMMIT",
                "BEGIN",
                "DELETE FROM draft",
                "ROLLBACK",
            ] {
                let result = run(false, statement).await.unwrap();
                if statement.starts_with("INSERT") {
                    assert_eq!(result.affected, Some(1));
                }
            }
            let result = run(false, "SELECT id FROM draft").await.unwrap();
            assert_eq!(result.affected, None);
            assert_eq!(result.rows, vec![vec![Some("1".into())]]);
            sessions.close(&p.id, Some("tab"));
            assert!(run(false, "SELECT 1").await.is_err());
        }
        println!(
            "{} search, streaming and supported session operations OK",
            p.id
        );
    }
}

#[tokio::test]
async fn sqlite_rebuild_preserves_rows_indexes_triggers_and_rejects_bad_constraints() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("migration.sqlite");
    let connection = rusqlite::Connection::open(&path).unwrap();
    connection
        .execute_batch(
            "CREATE TABLE parent (id integer primary key); INSERT INTO parent VALUES(1);
       CREATE TABLE orders (id integer primary key, title text, ref int REFERENCES parent(id));
       CREATE INDEX orders_title ON orders(title);
       CREATE TRIGGER orders_insert AFTER INSERT ON orders BEGIN SELECT NEW.title; END;
       CREATE VIEW catalog AS SELECT id,title FROM orders;
       INSERT INTO orders VALUES(1,'7',1);",
        )
        .unwrap();
    let mut profile = sqlite_profile(&path);
    profile.read_only = false;
    let token = CancellationToken::new();
    let migration = |body: &str| {
        let original: String = connection
            .query_row(
                "SELECT sql FROM sqlite_schema WHERE name='orders'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        serde_json::from_value::<migrate::Migration>(serde_json::json!({"table":"orders","definition":body,"original":original,"columns":["id","title","ref"]})).unwrap()
    };
    migration("(id integer PRIMARY KEY,title integer DEFAULT 3,ref int REFERENCES parent(id))")
        .run(&profile, None, &token)
        .await
        .unwrap();
    let title: i64 = connection
        .query_row("SELECT title FROM catalog WHERE id=1", [], |row| row.get(0))
        .unwrap();
    assert_eq!(title, 7);
    let count: i64 = connection
        .query_row(
            "SELECT count(*) FROM sqlite_schema WHERE name IN ('orders_title','orders_insert')",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(count, 2);
    assert!(migration(
        "(id integer PRIMARY KEY,title integer,ref int REFERENCES parent(id) CHECK(ref>2))"
    )
    .run(&profile, None, &token)
    .await
    .is_err());
    let count: i64 = connection
        .query_row("SELECT count(*) FROM orders", [], |row| row.get(0))
        .unwrap();
    assert_eq!(count, 1);

    connection
        .query_row("PRAGMA journal_mode=WAL", [], |row| row.get::<_, String>(0))
        .unwrap();
    let archive = dir.path().join("backup.sqlite");
    let restore = dir.path().join("restored.sqlite");
    backup::Backup {
        restore: false,
        path: archive.clone(),
        target: None,
    }
    .run(&profile, None, None, &token)
    .await
    .unwrap();
    backup::Backup {
        restore: true,
        path: archive,
        target: Some(restore.to_string_lossy().into_owned()),
    }
    .run(&profile, None, None, &token)
    .await
    .unwrap();
    let copy = rusqlite::Connection::open(restore).unwrap();
    assert_eq!(
        copy.query_row("SELECT title FROM orders", [], |row| row.get::<_, i64>(0))
            .unwrap(),
        7
    );
}

#[tokio::test]
#[ignore = "requires disposable SQL/SSH fixtures and matching pg_dump / pg_restore"]
async fn live_backup_and_restore() {
    let path = std::env::var("GITSTREAM_SQL_FIXTURE").unwrap();
    let fixtures: Vec<Fixture> = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    let temp = tempfile::tempdir().unwrap();
    let cancel = CancellationToken::new();
    for fixture in fixtures {
        let mut profile = fixture.profile;
        let password = fixture.password.as_deref();
        if profile.engine == Engine::Clickhouse {
            continue;
        }
        profile.read_only = false;
        let artifact = temp.path().join(format!("{}.backup", profile.id));
        backup::Backup {
            restore: false,
            path: artifact.clone(),
            target: None,
        }
        .run(&profile, password, None, &cancel)
        .await
        .unwrap();
        let db = format!(
            "gs_test_restore_{}_{}",
            std::process::id(),
            if profile.ssh.is_some() {
                "ssh"
            } else {
                "direct"
            }
        );
        let target = if profile.engine == Engine::Postgres {
            db.clone()
        } else {
            temp.path()
                .join(format!("{}-restored.sqlite", profile.id))
                .to_string_lossy()
                .into_owned()
        };
        backup::Backup {
            restore: true,
            path: artifact,
            target: Some(target.clone()),
        }
        .run(&profile, password, None, &cancel)
        .await
        .unwrap();
        let mut copy = profile.clone();
        if copy.engine == Engine::Postgres {
            copy.database = Some(target);
        } else {
            copy.path = Some(target);
        }
        let rows = execute(
            &copy,
            password,
            None,
            query("SELECT id,name FROM sample ORDER BY id"),
            cancel.clone(),
        )
        .await
        .unwrap();
        assert_eq!(rows.rows.len(), 2);
        if copy.engine == Engine::Postgres {
            execute(
                &profile,
                password,
                None,
                query(&format!("DROP DATABASE {db}")),
                cancel.clone(),
            )
            .await
            .unwrap();
        }
        println!("{} backup and restore OK", profile.id);
    }
}
