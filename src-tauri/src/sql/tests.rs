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
        control_path: None,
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
    assert!(execute(&profile, None, None, Operation::Probe, cancel())
        .await
        .is_err());
    assert!(!dir.path().join("absent.sqlite").exists());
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

    for fixture in fixtures {
        let profile = fixture.profile;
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
        let enabled = call(Operation::Probe)
            .await
            .unwrap_or_else(|error| panic!("{} probe: {error}", profile.id));
        assert_eq!(enabled.rows[0][0].as_deref(), Some("1"));
        let objects = call(Operation::Objects)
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
