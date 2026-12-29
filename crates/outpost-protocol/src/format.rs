//! Formatting a file with a program of its project or its host.

use serde::{Deserialize, Serialize};

/// Which formatter may take a file.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum FormatChoice {
    /// Only one the project has a configuration for.
    Project,
    /// The first that is installed.
    Any,
    Named {
        name: String,
    },
}
