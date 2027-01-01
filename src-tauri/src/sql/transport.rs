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
            "ConnectTimeout=10",
            "-o",
            "ServerAliveInterval=10",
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
            let mut child = ssh_command(ssh, askpass, profile.control_path.as_deref())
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

pub fn with_diagnostics(error: impl std::fmt::Display, diagnostics: &Diagnostics) -> String {
    let ssh = diagnostics.lock().unwrap();
    if ssh.is_empty() {
        error.to_string()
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
