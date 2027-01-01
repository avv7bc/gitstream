use super::{postgres, sqlite, text, transport, Askpass, Engine, Profile, Result, Rows, CANCELLED};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use tokio_util::sync::CancellationToken;

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Backup {
    pub restore: bool,
    pub path: PathBuf,
    pub target: Option<String>,
}

impl Backup {
    pub async fn run(
        self,
        profile: &Profile,
        password: Option<&str>,
        askpass: Option<&Askpass>,
        cancel: &CancellationToken,
    ) -> Result<Rows> {
        if self.path.as_os_str().is_empty() || (self.restore && profile.read_only) {
            return Err("Invalid backup operation".into());
        }
        let target = self.target.as_deref().unwrap_or_default();
        match profile.engine {
            Engine::Postgres => self.postgres(profile, password, askpass, cancel).await?,
            Engine::Sqlite => {
                sqlite::backup(
                    profile,
                    askpass,
                    &self.path,
                    if self.restore {
                        Some(Path::new(target))
                    } else {
                        None
                    },
                    cancel,
                )
                .await?
            }
            Engine::Clickhouse => {
                return Err("Use server-side BACKUP or RESTORE for ClickHouse".into())
            }
        }
        Ok(Rows::default())
    }

    async fn postgres(
        &self,
        profile: &Profile,
        password: Option<&str>,
        askpass: Option<&Askpass>,
        cancel: &CancellationToken,
    ) -> Result<()> {
        let path = self.path.clone();
        let mut target = profile.database().to_owned();
        if self.restore {
            let name = self
                .target
                .as_deref()
                .filter(|name| !name.trim().is_empty() && name.len() <= 63 && !name.contains('\0'))
                .ok_or("Enter a new database name")?;
            if !path.is_file() {
                return Err("Backup archive is unavailable".into());
            }
            let validation = cli("pg_restore")
                .arg("--list")
                .arg("--")
                .arg(&path)
                .stdout(Stdio::null())
                .output()
                .await
                .map_err(|error| format!("Could not start pg_restore: {error}"))?;
            if !validation.status.success() {
                return Err(short_error(&validation.stderr));
            }
            let session = postgres::connect(profile, password, askpass, cancel).await?;
            session
                .collect(&format!("CREATE DATABASE {}", ident(name)), 1, false, None)
                .await?;
            target = name.to_owned();
        }
        let temp = if self.restore {
            None
        } else {
            Some(
                tempfile::NamedTempFile::new_in(path.parent().ok_or("Missing backup directory")?)
                    .map_err(text)?,
            )
        };
        let bin = if self.restore {
            "pg_restore"
        } else {
            "pg_dump"
        };
        let mut command = cli(bin);
        command
            .env("PGHOST", profile.host())
            .env("PGPORT", profile.port().to_string())
            .env("PGUSER", profile.user())
            .env("PGDATABASE", &target)
            .env("PGCONNECT_TIMEOUT", "10")
            .env(
                "PGSSLMODE",
                if profile.tls() {
                    "verify-full"
                } else {
                    "disable"
                },
            )
            .env_remove("PGOPTIONS")
            .env_remove("PGSERVICE")
            .env_remove("PGHOSTADDR")
            .env("PGPASSWORD", password.unwrap_or_default());
        let proxy = if profile.ssh.is_some() {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
                .await
                .map_err(text)?;
            command.env("PGHOSTADDR", "127.0.0.1").env(
                "PGPORT",
                listener.local_addr().map_err(text)?.port().to_string(),
            );
            Some(listener)
        } else {
            None
        };
        if let Some(file) = &temp {
            command.args(["--format=custom", "--file"]).arg(file.path());
        } else {
            command
                .args([
                    "--single-transaction",
                    "--exit-on-error",
                    "--no-owner",
                    "--dbname",
                ])
                .arg(format!(
                    "dbname='{}'",
                    target.replace('\\', "\\\\").replace('\'', "\\'")
                ));
            command.arg("--").arg(&path);
        }
        let operation = async {
            let mut child = command
                .spawn()
                .map_err(|error| format!("Could not start {bin}: {error}"))?;
            let stderr = child.stderr.take().ok_or("Missing backup process output")?;
            let errors = tokio::spawn(super::read_bounded(stderr, 128 * 1024));
            let _guard = transport::AbortOnDrop(errors.abort_handle());
            let status = child.wait().await.map_err(text)?;
            let errors = errors.await.map_err(text)?.map_err(text)?;
            if status.success() {
                Ok(())
            } else {
                Err(short_error(&errors))
            }
        };
        let forward = async {
            let Some(listener) = proxy else {
                return std::future::pending::<Result<()>>().await;
            };
            let mut connections = tokio::task::JoinSet::<Result<()>>::new();
            loop {
                tokio::select! {
                    accepted=listener.accept()=>{
                        let (mut client,_)=accepted.map_err(text)?;
                        let p=profile.clone();
                        let auth=askpass.cloned();
                        connections.spawn(async move {
                            let (mut tunnel,_)=transport::open(&p,auth.as_ref()).await?;
                            tokio::io::copy_bidirectional(&mut client,&mut tunnel).await.map_err(text)?;
                            Ok(())
                        });
                    }
                    completed=connections.join_next(), if !connections.is_empty()=>{
                        if let Some(result)=completed { result.map_err(text)??; }
                    }
                }
            }
        };
        tokio::select! {
            _=cancel.cancelled()=>return Err(CANCELLED.into()),
            result=forward=>result?,
            result=operation=>result?,
        };
        if let Some(file) = temp {
            file.persist(&path).map_err(text)?;
        }
        Ok(())
    }
}

fn cli(program: &str) -> tokio::process::Command {
    let mut command = tokio::process::Command::from(crate::shell_env::command(program));
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .arg("--no-password");
    command
}

pub(super) fn ident(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

fn short_error(detail: &[u8]) -> String {
    super::short_cell(String::from_utf8_lossy(detail).trim().to_owned())
}
