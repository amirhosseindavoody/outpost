//! Native Shell bridge for the daemon-backed explorer and viewer.
//!
//! The bridge is split by concern:
//! - `host`: the `WorkspaceHost` methods the UI calls,
//! - `window`: the `WindowHost` methods, for what belongs to no workspace,
//! - `connection`: the request connections to outpostd and opening a workspace,
//! - `machines`: the machines to open folders on, and a look at their folders,
//! - `edits`: the changes an editor reports, sent as they are,
//! - `stream`: the pushed event stream for terminals and workspace events,
//! - `config`: client-side state, configuration, theme and locale files,
//! - `terminal`: terminal output decoding,
//! - `updates`: new releases of outpost itself,
//! - `devcontainer`: background dev container jobs,
//! - `notices`: desktop notifications shared by this computer's windows,
//! - `paste`: images pasted into a file, saved beside it,
//! - `questions`: what SSH asks the user on the way to a host,
//! - `keys`: what a shortcut can't say about the key that was pressed,
//! - `peers`: other hosts open in the same window, and copies between hosts.

mod arguments;
mod config;
mod connection;
mod devcontainer;
mod edits;
mod forward;
mod host;
mod keys;
mod machines;
mod mermaid;
mod notices;
mod paste;
mod peers;
mod questions;
mod repositories;
mod stream;
mod terminal;
mod updates;
mod viewer;
mod window;

use nsh_core::prelude::*;

pub use connection::set_target;
pub use host::WorkspaceHost;

#[native_module("outpost-native")]
fn native(registry: &mut Registry) {
    registry.module::<WorkspaceHost>();
    registry.module::<window::WindowHost>();
    registry.module::<updates::Releases>();
    registry.module::<notices::Notices>();
    registry.module::<questions::SshQuestions>();
    registry.module::<edits::BufferEdits>();
}
