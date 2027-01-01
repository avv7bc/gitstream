use super::{read_bounded, text, Askpass, Profile, Result, Ssh, SshAuth};
use std::io;
use std::path::Path;
use std::pin::Pin;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use tokio::io::{AsyncRead, AsyncWrite, Join, ReadBuf};
use tokio::net::TcpStream;
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio_util::sync::CancellationToken;

pub trait Stream: AsyncRead + AsyncWrite + Unpin + Send {}
impl<S: AsyncRead + AsyncWrite + Unpin + Send> Stream for S {}
pub type StreamBox = Box<dyn Stream>;
pub type Diagnostics = Arc<Mutex<String>>;

pub fn authority(host: &str, port: u16) -> String {
    if host.contains(':') {
        format!("[{host}]:{port}")
    } else {
        format!("{host}:{port}")
    }
}

pub fn ssh_command(ssh: &Ssh, askpass: Option<&Askpass>, control_path: Option<&Path>) -> Command {
    let mut command = crate::shell_env::tokio_command("ssh");
    command
        .args([
            "-T",
            "-o",
            "ConnectTimeout=6",
            "-o",
            "ServerAliveInterval=4",
            "-o",
            "ServerAliveCountMax=2",
            "-o",
            "ForwardAgent=no",
            "-o",
            "ForwardX11=no",
            "-o",
            "ClearAllForwardings=yes",
        ])
        .arg("-p")
        .arg(ssh.port.to_string())
        .arg("-l")
        .arg(&ssh.user)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    if let Some(path) = control_path {
        command
            .arg("-S")
            .arg(path)
            .args(["-o", "ControlMaster=auto", "-o", "ControlPersist=120"]);
    } else {
        command.args(["-o", "ControlPath=none", "-o", "ControlMaster=no"]);
    }
    match ssh.auth {
        SshAuth::Agent => {
            command.args([
                "-o",
                "PreferredAuthentications=publickey",
                "-o",
                "NumberOfPasswordPrompts=0",
            ]);
        }
        SshAuth::Key => {
            command.args([
                "-o",
                "PreferredAuthentications=publickey",
                "-o",
                "IdentitiesOnly=yes",
            ]);
            if let Some(path) = &ssh.key_path {
                command.arg("-i").arg(path);
            }
        }
        SshAuth::Password => {
            command.args([
                "-o",
                "PreferredAuthentications=keyboard-interactive,password",
            ]);
        }
    }
    if let Some(askpass) = askpass {
        command
            .args(["-o", "StrictHostKeyChecking=ask", "-o", "BatchMode=no"])
            .env("SSH_ASKPASS", &askpass.executable)
            .env("SSH_ASKPASS_REQUIRE", "force")
            .env("GITSTREAM_ASKPASS_PIPE", &askpass.address)
            .env("GITSTREAM_ASKPASS_NONCE", &askpass.nonce)
            .env("LC_ALL", "C");
    } else {
        command
            .args(["-o", "StrictHostKeyChecking=yes", "-o", "BatchMode=yes"])
            .env("SSH_ASKPASS_REQUIRE", "never");
    }
    command
}

pub async fn probe_ssh(
    ssh: &Ssh,
    askpass: Option<&Askpass>,
    cancel: &CancellationToken,
) -> Result<()> {
    use tokio::io::AsyncReadExt;

    ssh.validate()?;
    // LocalCommand runs after authentication, even on hosts that forbid remote sessions.
    let probe = async {
        let mut child = ssh_command(ssh, askpass, None)
            .args([
                "-N",
                "-o",
                "PermitLocalCommand=yes",
                "-o",
                "LocalCommand=echo connected",
                "--",
            ])
            .arg(&ssh.host)
            .stdin(Stdio::null())
            .spawn()
            .map_err(|error| format!("Could not start OpenSSH: {error}"))?;
        let mut stdout = child.stdout.take().ok_or("Missing SSH stdout")?;
        let stderr = child.stderr.take().ok_or("Missing SSH stderr")?;
        let errors = tokio::spawn(read_bounded(stderr, 32 * 1024));
        let _guard = AbortOnDrop(errors.abort_handle());
        let mut marker = [0; 9];
        let authenticated = stdout.read_exact(&mut marker).await.is_ok() && &marker == b"connected";
        let _ = child.kill().await;
        if authenticated {
            return Ok(());
        }
        let bytes = errors.await.map_err(text)?.map_err(text)?;
        let error = String::from_utf8_lossy(&bytes);
        Err(ssh_error(if error.trim().is_empty() {
            "Connection closed before authentication"
        } else {
            error.trim()
        }))
    };
    tokio::select! {
        biased;
        _ = cancel.cancelled() => Err(super::CANCELLED.into()),
        _ = tokio::time::sleep(super::QUERY_TIMEOUT) => Err(ssh_error("Connection timed out")),
        result = probe => result,
    }
}

struct SshStream {
    io: Join<ChildStdout, ChildStdin>,
    _process: Child,
}

impl AsyncRead for SshStream {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        Pin::new(&mut self.io).poll_read(cx, buf)
    }
}

impl AsyncWrite for SshStream {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.io).poll_write(cx, buf)
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.io).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.io).poll_shutdown(cx)
    }
}

pub async fn open(
    profile: &Profile,
    askpass: Option<&Askpass>,
) -> Result<(StreamBox, Diagnostics)> {
    let target = authority(profile.host(), profile.port());
    let diagnostics = Diagnostics::default();
    let stream: StreamBox = match &profile.ssh {
        None => Box::new(TcpStream::connect(&target).await.map_err(text)?),
        Some(ssh) => {
            let mut child = ssh_command(ssh, askpass, profile.control_path().as_deref())
                .arg("-W")
                .arg(&target)
                .arg("--")
                .arg(&ssh.host)
                .spawn()
                .map_err(|error| format!("Could not start OpenSSH: {error}"))?;
            let stdout = child.stdout.take().ok_or("Missing SSH stdout")?;
            let stdin = child.stdin.take().ok_or("Missing SSH stdin")?;
            if let Some(stderr) = child.stderr.take() {
                let messages = diagnostics.clone();
                tokio::spawn(async move {
                    if let Ok(bytes) = read_bounded(stderr, 32 * 1024).await {
                        *messages.lock().unwrap() =
                            String::from_utf8_lossy(&bytes).trim().to_owned();
                    }
                });
            }
            Box::new(SshStream {
                io: tokio::io::join(stdout, stdin),
                _process: child,
            })
        }
    };
    Ok((stream, diagnostics))
}

pub fn ssh_error(error: impl std::fmt::Display) -> String {
    format!("SSH: {error}")
}

pub fn failure(profile: &Profile, error: impl std::fmt::Display) -> String {
    if profile.ssh.is_some() {
        ssh_error(error)
    } else {
        error.to_string()
    }
}

pub fn with_diagnostics(
    profile: &Profile,
    error: impl std::fmt::Display,
    diagnostics: &Diagnostics,
) -> String {
    let error = failure(profile, error);
    let ssh = diagnostics.lock().unwrap();
    if ssh.is_empty() {
        error
    } else {
        format!("{error}\n{ssh}")
    }
}

pub async fn connect(
    profile: &Profile,
    askpass: Option<&Askpass>,
    cancel: &CancellationToken,
) -> Result<(StreamBox, Diagnostics)> {
    tokio::select! {
        _ = cancel.cancelled() => Err(super::CANCELLED.into()),
        result = open(profile, askpass) => result
    }
}

pub struct AbortOnDrop(pub tokio::task::AbortHandle);

impl Drop for AbortOnDrop {
    fn drop(&mut self) {
        self.0.abort();
    }
}

pub async fn prepare_clickhouse_master(profile: &Profile, askpass: Option<&Askpass>) -> Result<()> {
    let control = profile.control_path();
    let (Some(ssh), Some(socket)) = (&profile.ssh, control.as_deref()) else {
        return Ok(());
    };
    if ssh.forward_only || socket.exists() {
        return Ok(());
    }

    // OpenSSH 9.2 sets TCP_NODELAY on the server when a session starts.
    // Forwarding alone can stall small, split HTTP responses for a delayed ACK.
    let mut child = ssh_command(ssh, askpass, Some(socket))
        .arg("--")
        .arg(&ssh.host)
        .arg("true")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .spawn()
        .map_err(|error| format!("Could not start OpenSSH: {error}"))?;
    let stderr = child.stderr.take().ok_or("Missing SSH stderr")?;
    let error = tokio::spawn(read_bounded(stderr, 32 * 1024));
    let _guard = AbortOnDrop(error.abort_handle());

    // A forwarding-only server may reject sessions or run a forced command.
    // Once authenticated, do not wait indefinitely for that command to exit.
    let status = loop {
        tokio::select! {
            status = child.wait() => break status.map_err(text)?,
            _ = tokio::time::sleep(std::time::Duration::from_secs(1)) => {
                if socket.exists() {
                    return Ok(());
                }
            }
        }
    };
    if !status.success() && !socket.exists() {
        let message = error.await.map_err(text)?.map_err(text)?;
        return Err(ssh_error(String::from_utf8_lossy(&message).trim()));
    }
    Ok(())
}
