//! Listening ports of the programs a workspace's terminals started: a dev
//! server in a terminal shows up here, so the window can offer to open it
//! (forwarded over SSH when the workspace is remote). Linux reads
//! `/proc/net/tcp*` for sockets in the LISTEN state and `/proc/<pid>/fd` to
//! find the process that holds each one. macOS asks `lsof` and `ps`,
//! and Windows `netstat`.

#[cfg(target_os = "linux")]
use std::collections::BTreeMap;
use std::collections::{HashMap, HashSet};
#[cfg(target_os = "linux")]
use std::fs;

/// A socket in the LISTEN state, from one line of `/proc/net/tcp` or `tcp6`:
/// its address, port and inode.
#[cfg(any(test, target_os = "linux"))]
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Listener {
    pub address: String,
    pub port: u16,
    pub inode: u64,
}

/// Parses `/proc/net/tcp` or `/proc/net/tcp6` text into its listening sockets.
#[cfg(any(test, target_os = "linux"))]
pub fn parse_proc_net(text: &str, v6: bool) -> Vec<Listener> {
    let mut out = Vec::new();
    for line in text.lines().skip(1) {
        let fields: Vec<&str> = line.split_whitespace().collect();
        if fields.len() < 10 || fields[3] != "0A" {
            continue;
        }
        let Some((address, port)) = fields[1].split_once(':') else {
            continue;
        };
        let (Ok(port), Ok(inode)) = (u16::from_str_radix(port, 16), fields[9].parse::<u64>())
        else {
            continue;
        };
        if inode == 0 {
            continue;
        }
        out.push(Listener {
            address: address_text(address, v6),
            port,
            inode,
        });
    }
    out
}

/// A `/proc/net` hex address as text: `0100007F` → `127.0.0.1`.
#[cfg(any(test, target_os = "linux"))]
fn address_text(hex: &str, v6: bool) -> String {
    let bytes: Vec<u8> = (0..hex.len() / 2)
        .filter_map(|index| u8::from_str_radix(&hex[index * 2..index * 2 + 2], 16).ok())
        .collect();
    if !v6 && bytes.len() == 4 {
        // Each 32-bit word is in host (little-endian) order.
        return format!("{}.{}.{}.{}", bytes[3], bytes[2], bytes[1], bytes[0]);
    }
    if v6 && bytes.len() == 16 {
        if bytes.iter().all(|byte| *byte == 0) {
            return "::".into();
        }
        let words: Vec<u8> = bytes
            .chunks(4)
            .flat_map(|word| word.iter().rev().copied())
            .collect();
        if words[..10].iter().all(|byte| *byte == 0) && words[10] == 0xff && words[11] == 0xff {
            return format!("{}.{}.{}.{}", words[12], words[13], words[14], words[15]);
        }
        if words[..15].iter().all(|byte| *byte == 0) && words[15] == 1 {
            return "::1".into();
        }
        return words
            .chunks(2)
            .map(|pair| format!("{:x}", u16::from_be_bytes([pair[0], pair[1]])))
            .collect::<Vec<_>>()
            .join(":");
    }
    hex.to_owned()
}

/// One listening port and the terminal whose program holds it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Found {
    pub port: u16,
    pub address: String,
    pub pid: u32,
    pub command: String,
    pub root_pid: u32,
}

/// The listening ports held by `roots` (terminal shells' pids) or their
/// descendants, one entry per port, lowest port first.
#[cfg(target_os = "linux")]
pub fn find(roots: &[u32]) -> Vec<Found> {
    if roots.is_empty() {
        return Vec::new();
    }
    let mut listeners = Vec::new();
    for (file, v6) in [("/proc/net/tcp", false), ("/proc/net/tcp6", true)] {
        if let Ok(text) = fs::read_to_string(file) {
            listeners.extend(parse_proc_net(&text, v6));
        }
    }
    if listeners.is_empty() {
        return Vec::new();
    }
    let inodes: HashMap<u64, &Listener> = listeners
        .iter()
        .map(|listener| (listener.inode, listener))
        .collect();
    // Parent of every process, to walk up to a terminal's shell.
    let mut parents: HashMap<u32, u32> = HashMap::new();
    let mut pids = Vec::new();
    for entry in fs::read_dir("/proc").into_iter().flatten().flatten() {
        let Ok(pid) = entry.file_name().to_string_lossy().parse::<u32>() else {
            continue;
        };
        if let Some(parent) = parent_of(pid) {
            parents.insert(pid, parent);
        }
        pids.push(pid);
    }
    let root_of = |pid| root_of(pid, roots, &parents);
    let mut found: BTreeMap<u16, Found> = BTreeMap::new();
    for pid in pids {
        let Some(root) = root_of(pid) else { continue };
        let Ok(fds) = fs::read_dir(format!("/proc/{pid}/fd")) else {
            continue;
        };
        for fd in fds.flatten() {
            let Ok(target) = fs::read_link(fd.path()) else {
                continue;
            };
            let target = target.to_string_lossy();
            let Some(inode) = target
                .strip_prefix("socket:[")
                .and_then(|rest| rest.strip_suffix(']'))
                .and_then(|value| value.parse::<u64>().ok())
            else {
                continue;
            };
            if let Some(listener) = inodes.get(&inode) {
                found.entry(listener.port).or_insert_with(|| Found {
                    port: listener.port,
                    address: listener.address.clone(),
                    pid,
                    command: command_of(pid),
                    root_pid: root,
                });
            }
        }
    }
    found.into_values().collect()
}

/// Which of `roots` the process `pid` descends from.
fn root_of(mut pid: u32, roots: &[u32], parents: &HashMap<u32, u32>) -> Option<u32> {
    let mut seen = HashSet::new();
    while pid > 1 && seen.insert(pid) {
        if roots.contains(&pid) {
            return Some(pid);
        }
        pid = *parents.get(&pid)?;
    }
    None
}

#[cfg(target_os = "macos")]
pub fn find(roots: &[u32]) -> Vec<Found> {
    let run = |program: &str, args: &[&str]| {
        let output = outpost_protocol::local::background(program).args(args).output().ok()?;
        String::from_utf8(output.stdout).ok()
    };
    if roots.is_empty() {
        return Vec::new();
    }
    let (Some(sockets), Some(processes)) = (
        run("lsof", &["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpcn"]),
        run("ps", &["-axo", "pid=,ppid="]),
    ) else {
        return Vec::new();
    };
    parse_lsof(&sockets, roots, &parse_ps(&processes))
}

/// `ps -axo pid=,ppid=` as each process's parent.
#[cfg(any(test, target_os = "macos"))]
fn parse_ps(text: &str) -> HashMap<u32, u32> {
    text.lines()
        .filter_map(|line| {
            let mut fields = line.split_whitespace();
            Some((fields.next()?.parse().ok()?, fields.next()?.parse().ok()?))
        })
        .collect()
}

/// `lsof -Fpcn`: a line per field, its first letter saying which.
#[cfg(any(test, target_os = "macos"))]
fn parse_lsof(text: &str, roots: &[u32], parents: &HashMap<u32, u32>) -> Vec<Found> {
    let mut found: Vec<Found> = Vec::new();
    let (mut pid, mut command) = (0, "");
    for line in text.lines() {
        let Some((field, value)) = line.split_at_checked(1) else { continue };
        match field {
            "p" => pid = value.parse().unwrap_or(0),
            "c" => command = value,
            "n" => {
                let Some((address, port)) = value.rsplit_once(':') else { continue };
                let (Ok(port), Some(root_pid)) = (port.parse(), root_of(pid, roots, parents)) else { continue };
                if found.iter().any(|known| known.port == port) {
                    continue;
                }
                let address = match address.trim_matches(['[', ']']) {
                    "*" => "0.0.0.0",
                    other => other,
                };
                found.push(Found { port, address: address.into(), pid, command: command.into(), root_pid });
            }
            _ => {}
        }
    }
    found.sort_by_key(|port| port.port);
    found
}

#[cfg(windows)]
pub fn find(roots: &[u32]) -> Vec<Found> {
    if roots.is_empty() {
        return Vec::new();
    }
    let Ok(output) = outpost_protocol::local::background("netstat").args(["-ano", "-p", "TCP"]).output() else {
        return Vec::new();
    };
    parse_netstat(&String::from_utf8_lossy(&output.stdout), roots, &crate::host::processes())
}

/// `netstat -ano -p TCP`: address, other end, state and pid. A listener has no
/// other end; its state is a word of the system's language.
#[cfg(any(test, windows))]
fn parse_netstat(text: &str, roots: &[u32], processes: &HashMap<u32, (u32, String)>) -> Vec<Found> {
    let parents = processes.iter().map(|(pid, (parent, _))| (*pid, *parent)).collect();
    let mut found: Vec<Found> = Vec::new();
    for line in text.lines() {
        let fields: Vec<&str> = line.split_whitespace().collect();
        let ["TCP", address, "0.0.0.0:0", .., pid] = fields[..] else { continue };
        let Some((address, port)) = address.rsplit_once(':') else { continue };
        let (Ok(port), Ok(pid)) = (port.parse(), pid.parse()) else { continue };
        let Some(root_pid) = root_of(pid, roots, &parents) else { continue };
        if found.iter().any(|known| known.port == port) {
            continue;
        }
        let command = processes.get(&pid).map(|(_, name)| name.trim_end_matches(".exe").to_owned());
        found.push(Found { port, address: address.into(), pid, command: command.unwrap_or_default(), root_pid });
    }
    found.sort_by_key(|port| port.port);
    found
}

/// The parent pid from `/proc/<pid>/stat` (the field after the command name).
#[cfg(target_os = "linux")]
fn parent_of(pid: u32) -> Option<u32> {
    let stat = fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    let rest = &stat[stat.rfind(')')? + 2..];
    rest.split_whitespace().nth(1)?.parse().ok()
}

#[cfg(target_os = "linux")]
fn command_of(pid: u32) -> String {
    fs::read_to_string(format!("/proc/{pid}/comm"))
        .map(|name| name.trim().to_owned())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_netstat_in_any_language() {
        let text = "\r\nAktive Verbindungen\r\n\r\n  Proto  Lokale Adresse  Remoteadresse  Status  PID\r\n  TCP    127.0.0.1:5173         0.0.0.0:0              ABH\u{d6}REN       30\r\n  TCP    0.0.0.0:445  0.0.0.0:0  LISTENING  4\r\n  TCP    127.0.0.1:5200  127.0.0.1:5173  HERGESTELLT  30\r\n";
        let processes = HashMap::from([
            (30, (20, "node.exe".to_owned())),
            (20, (10, "cmd.exe".to_owned())),
            (4, (0, "System".to_owned())),
        ]);
        let found = parse_netstat(text, &[10], &processes);
        assert_eq!(found, [Found { port: 5173, address: "127.0.0.1".into(), pid: 30, command: "node".into(), root_pid: 10 }]);
    }

    #[test]
    fn reads_what_lsof_and_ps_print_on_a_mac() {
        let parents = parse_ps("    1     0\n  300     1\n  301   300\n  400     1\n");
        let sockets = "p301\ncnode\nf20\nn*:3000\nf21\nn[::1]:3001\np400\nccupsd\nf5\nn127.0.0.1:631\n";
        let found = parse_lsof(sockets, &[300], &parents);
        let short: Vec<_> = found.iter().map(|port| (port.port, port.address.as_str(), port.command.as_str(), port.root_pid)).collect();
        assert_eq!(short, [(3000, "0.0.0.0", "node", 300), (3001, "::1", "node", 300)]);
    }

    #[test]
    fn reads_listening_sockets_from_proc_net() {
        let tcp = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n\
   0: 0100007F:1435 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 4242 1 0000000000000000 100 0 0 10 0\n\
   1: 00000000:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 4343 1 0000000000000000 100 0 0 10 0\n\
   2: 0100007F:9C40 0100007F:1435 01 00000000:00000000 00:00000000 00000000  1000        0 4444 1 0000000000000000 20 4 30 10 -1\n";
        let found = parse_proc_net(tcp, false);
        assert_eq!(
            found,
            vec![
                Listener {
                    address: "127.0.0.1".into(),
                    port: 5173,
                    inode: 4242
                },
                Listener {
                    address: "0.0.0.0".into(),
                    port: 8080,
                    inode: 4343
                },
            ]
        );
        let tcp6 = "header\n   0: 00000000000000000000000001000000:0BB8 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 99 1\n";
        assert_eq!(parse_proc_net(tcp6, true)[0].address, "::1");
        assert_eq!(parse_proc_net(tcp6, true)[0].port, 3000);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn finds_a_port_a_child_of_a_terminal_listens_on() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        // This test process stands in for a terminal's program; its parent for the shell.
        let me = std::process::id();
        let parent = parent_of(me).unwrap();
        let found = find(&[parent]);
        let entry = found
            .iter()
            .find(|item| item.port == port)
            .expect("the test's own port");
        assert_eq!(entry.pid, me);
        assert_eq!(entry.root_pid, parent);
        assert!(find(&[]).is_empty());
        drop(listener);
    }
}
